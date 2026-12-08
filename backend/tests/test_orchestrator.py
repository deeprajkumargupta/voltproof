import pytest
from fastapi.testclient import TestClient

from app.db.models import Proof
from app.timeutil import iso_z
from app.trust.signing import verify_message

from .helpers import Edge, at

BASE_KW = 8.0
SIM = {"X-Sim-Token": "test-sim"}


def post_meter(client, ts, demand, clean):
    return client.post(
        "/v1/grid/meter",
        json={"ts": iso_z(ts), "demand_kw": demand, "clean_supply_kw": clean, "max_import_kw": 700},
        headers=SIM,
    )


def fleet(client, count=10):
    edges = []
    for i in range(count):
        edge = Edge(f"EV-{i:03d}", client, rated_kw=11.0, owner="OWN-001")
        assert edge.register().status_code == 201
        edges.append(edge)
    return edges


def poll_and_apply(client, edges, reduction, backend_public):
    for edge in edges:
        for command in client.get("/v1/commands/pending", params={"device_id": edge.device_id}).json():
            assert verify_message(command, backend_public)
            reduction[edge.device_id] = 0.0 if command["action"] == "restore" else command["target_kw"]
            assert edge.ack(command["command_id"], True, applied=reduction[edge.device_id]).status_code == 200


def drive(client, app, edges, ticks, liar=False, dip_from=4):
    orchestrator = app.state.rt.orchestrator
    backend_public = client.get("/v1/backend-key").json()["public_key"]
    reduction = {e.device_id: 0.0 for e in edges}
    results = []
    for minute in range(ticks):
        ts = at(minute)
        true_total = 0.0
        for edge in edges:
            reported = BASE_KW - reduction[edge.device_id]
            edge.send(ts, reported, flex=5.0)
            true_total += BASE_KW if liar else reported
        post_meter(client, ts, 220.0 + true_total, 300.0 if minute < dip_from else 150.0)
        results.append(orchestrator.tick())
        poll_and_apply(client, edges, reduction, backend_public)
    return results


def test_meter_requires_token(client):
    response = client.post("/v1/grid/meter", json={"ts": iso_z(at(0)), "demand_kw": 1, "clean_supply_kw": 1})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "BAD_SIM_TOKEN"


def test_idle_without_meter(app):
    assert app.state.rt.orchestrator.tick() == {"status": "idle"}


def test_cloud_pass_full_cycle_honest_devices_get_credits(client, app):
    edges = fleet(client)
    results = drive(client, app, edges, 11)
    statuses = [r["status"] for r in results]
    assert "event_started" in statuses and statuses[-1] == "settled"
    event = client.get("/v1/events").json()[0]
    assert event["status"] == "settled"
    detail = client.get(f"/v1/events/{event['id']}").json()
    reduces = [c for c in detail["commands"] if c["action"] == "reduce"]
    restores = [c for c in detail["commands"] if c["action"] == "restore"]
    assert len(reduces) == 10 and len(restores) == 10
    assert all(c["status"] == "acked" for c in reduces)
    proofs = client.get("/v1/proofs").json()
    assert len(proofs) == 10 and all(p["status"] == "confirmed" for p in proofs)
    assert all(p["chain_stub"] and p["tx_hash"].startswith("0xSTUB") for p in proofs)
    assert all(abs(p["flex_kwh"] - 0.375) < 0.01 for p in proofs)
    balance = client.get("/v1/credits/OWN-001").json()["balance"]
    assert abs(balance - 3.75) < 0.1
    kinds = [m["type"] for m in app.state.rt.bus.history]
    for expected in (
        "tick",
        "forecast",
        "dip_detected",
        "plan_created",
        "command_sent",
        "command_acked",
        "proof_built",
        "proof_confirmed",
        "event_status",
    ):
        assert expected in kinds
    assert "attack_blocked" not in kinds


def test_proof_verify_endpoint(client, app):
    edges = fleet(client)
    drive(client, app, edges, 11)
    proof = client.get("/v1/proofs").json()[0]
    verify = client.get(f"/v1/proofs/{proof['id']}/verify").json()
    assert verify["valid"] and verify["hash_matches"] and verify["readings_root_matches"]
    assert verify["chain_checked"] is False
    detail = client.get(f"/v1/proofs/{proof['id']}").json()
    assert detail["payload"]["device_hash"].startswith("0x")
    assert "EV-" not in detail["payload"]["device_hash"]


def test_fake_flex_is_blocked_and_pays_nothing(client, app):
    edges = fleet(client)
    drive(client, app, edges, 11, liar=True)
    event = client.get("/v1/events").json()[0]
    assert event["status"] == "failed"
    proofs = client.get("/v1/proofs").json()
    assert proofs and all(p["status"] == "withheld" and p["credits_minted"] == 0 for p in proofs)
    assert client.get("/v1/credits/OWN-001").json()["balance"] == 0
    anomalies = client.get("/v1/security/anomalies", params={"kind": "fake_flex"}).json()
    assert len(anomalies) == 10
    blocked = [m for m in app.state.rt.bus.history if m["type"] == "attack_blocked"]
    assert blocked[-1]["payload"] == {"scenario": "fake_flex", "reason": "cross_check_failed"}
    assert client.get("/v1/security/summary").json()["counts_by_kind"]["fake_flex"] == 10


def test_no_event_when_gap_stays_low(client, app):
    edges = fleet(client)
    results = drive(client, app, edges, 8, dip_from=100)
    assert all(r["status"] != "event_started" for r in results)
    assert client.get("/v1/events").json() == []


def test_blast_cap_trims_plan(app_factory):
    app = app_factory(blast_cap_pct=2.0)
    with TestClient(app) as client:
        edges = fleet(client)
        drive(client, app, edges, 6, dip_from=100)
        response = client.post("/v1/events", json={"target_reduction_kw": 50})
        assert response.status_code == 201
        plan = [m for m in app.state.rt.bus.history if m["type"] == "plan_created"][-1]["payload"]
        assert plan["trimmed_by_blast_limit"] is True
        assert sum(i["target_kw"] for i in plan["items"]) <= 14.0 + 1e-6


def test_manual_event_cancel_and_conflict(client, app):
    edges = fleet(client)
    drive(client, app, edges, 6, dip_from=100)
    created = client.post("/v1/events", json={"target_reduction_kw": 20})
    assert created.status_code == 201
    assert (
        client.post("/v1/events", json={"target_reduction_kw": 20}).json()["error"]["code"] == "EVENT_ACTIVE"
    )
    cancelled = client.post(f"/v1/events/{created.json()['id']}/cancel")
    assert cancelled.json()["status"] == "failed"
    detail = client.get(f"/v1/events/{created.json()['id']}").json()
    assert any(c["action"] == "restore" for c in detail["commands"])


def test_manual_event_needs_meter_data(client, make_edge):
    make_edge("EV-001")
    response = client.post("/v1/events", json={"target_reduction_kw": 10})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "NO_METER_DATA"


def test_device_states_follow_event(client, app):
    edges = fleet(client)
    drive(client, app, edges, 6, dip_from=100)
    client.post("/v1/events", json={"target_reduction_kw": 20})
    states = {d["id"]: d["state"] for d in client.get("/v1/devices").json()}
    assert "shifting" in states.values() and "idle" in states.values()


def test_pending_commands_delivered_once(client, app):
    edges = fleet(client, 3)
    drive(client, app, edges, 6, dip_from=100)
    client.post("/v1/events", json={"target_reduction_kw": 10})
    delivered = 0
    for edge in edges:
        first = client.get("/v1/commands/pending", params={"device_id": edge.device_id}).json()
        second = client.get("/v1/commands/pending", params={"device_id": edge.device_id}).json()
        delivered += len(first)
        assert second == []
    assert delivered >= 1


def test_ack_rules(client, app):
    edges = fleet(client, 3)
    drive(client, app, edges, 6, dip_from=100)
    client.post("/v1/events", json={"target_reduction_kw": 10})
    target = None
    for edge in edges:
        pending = client.get("/v1/commands/pending", params={"device_id": edge.device_id}).json()
        if pending:
            target, command = edge, pending[0]
            break
    assert target is not None
    other = next(e for e in edges if e is not target)
    forged = other.ack(command["command_id"], True)
    assert forged.status_code == 404
    refused = target.ack(command["command_id"], False, reason="floor_breach")
    assert refused.status_code == 200
    assert target.ack(command["command_id"], True).status_code == 409
    detail = client.get(f"/v1/events/{command['event_id']}").json()
    mine = [c for c in detail["commands"] if c["command_id"] == command["command_id"]][0]
    assert mine["status"] == "refused" and mine["refusal_reason"] == "floor_breach"


def test_ack_with_bad_signature_rejected(client, app):
    edges = fleet(client, 2)
    drive(client, app, edges, 6, dip_from=100)
    client.post("/v1/events", json={"target_reduction_kw": 5})
    command = None
    for edge in edges:
        pending = client.get("/v1/commands/pending", params={"device_id": edge.device_id}).json()
        if pending:
            command, owner = pending[0], edge
            break
    message = {
        "command_id": command["command_id"],
        "device_id": owner.device_id,
        "accepted": True,
        "reason": None,
        "applied_kw": 1.0,
        "ts": iso_z(at(0)),
        "nonce": "n1",
        "signature": "AAAA",
    }
    response = client.post(f"/v1/commands/{command['command_id']}/ack", json=message)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "BAD_SIGNATURE"


def test_websocket_streams_envelopes(client, make_edge):
    edge = make_edge("EV-001")
    with client.websocket_connect("/v1/ws") as ws:
        edge.send(at(0), 3.0)
        message = ws.receive_json()
    assert message["type"] == "reading_accepted"
    assert message["payload"]["device_id"] == "EV-001"


def test_scenarios_queue_and_reset(client, app):
    assert "fake_flex" in client.get("/v1/scenarios").json()["scenarios"]
    assert client.post("/v1/scenarios/cloud_pass/start").status_code == 202
    assert client.post("/v1/scenarios/nope/start").status_code == 404
    assert client.get("/v1/scenarios/pending").status_code == 401
    pending = client.get("/v1/scenarios/pending", headers=SIM).json()
    assert pending[0]["name"] == "cloud_pass"
    assert client.get("/v1/scenarios/pending", headers=SIM).json() == []
    assert client.post("/v1/scenarios/reset").json() == {"status": "reset"}


@pytest.mark.parametrize(
    ("scenario", "anomaly_kind", "defense"),
    [
        ("fake_flex", "fake_flex", "check_fake_flex"),
        ("botnet_burst", "botnet_burst", "apply_blast_cap"),
        ("replay_attack", "replay_attack", "nonce_registry"),
    ],
)
def test_attack_scenarios_execute_persist_and_broadcast(
    client, app, scenario, anomaly_kind, defense
):
    with client.websocket_connect("/v1/ws") as websocket:
        response = client.post(f"/v1/scenarios/{scenario}/start")
        message = websocket.receive_json()
    assert response.status_code == 202
    assert response.json()["status"] == "blocked"
    assert response.json()["defense"] == defense
    assert message["type"] == "attack_blocked"
    assert message["payload"]["scenario"] == scenario
    assert message["payload"]["defense"] == defense
    assert client.get("/v1/scenarios/pending", headers=SIM).json() == []

    anomalies = client.get("/v1/security/anomalies", params={"kind": anomaly_kind}).json()
    assert len(anomalies) == 1
    assert anomalies[0]["device_id"] == response.json()["device_id"]
    if scenario == "botnet_burst":
        assert anomalies[0]["detail"]["requested_commands"] == 100
        assert anomalies[0]["detail"]["accepted_commands"] < 100

    blocked = [message for message in app.state.rt.bus.history if message["type"] == "attack_blocked"]
    assert len(blocked) == 1
    assert blocked[0]["payload"]["scenario"] == scenario
    assert blocked[0]["payload"]["defense"] == defense
    assert blocked[0]["payload"]["device_id"] == response.json()["device_id"]


def test_scenarios_disabled_outside_demo(app_factory):
    app = app_factory(demo_mode=False)
    with TestClient(app) as client:
        assert client.post("/v1/scenarios/fake_flex/start").status_code == 403
        assert client.post("/v1/simulator/start").status_code == 403


def test_simulator_control_endpoints_are_idempotent(client, monkeypatch):
    from app.api import scenarios

    class FakeProcess:
        pid = 12345

        def __init__(self):
            self.returncode = None

        def poll(self):
            return self.returncode

        def terminate(self):
            self.returncode = 0

        def wait(self, timeout):
            return self.returncode

        def kill(self):
            self.returncode = -9

    processes = []

    def fake_popen(*args, **kwargs):
        process = FakeProcess()
        processes.append(process)
        return process

    monkeypatch.setattr(scenarios.subprocess, "Popen", fake_popen)

    first = client.post("/v1/simulator/start")
    second = client.post("/v1/simulator/start")
    assert first.status_code == 202
    assert first.json()["already_running"] is False
    assert second.json()["already_running"] is True
    assert len(processes) == 1
    assert client.get("/v1/simulator/status").json() == {"status": "running", "pid": 12345}
    assert client.post("/v1/simulator/stop").json() == {"status": "stopped", "stopped": True}
    assert client.get("/v1/simulator/status").json() == {"status": "stopped", "pid": None}


def test_on_chain_proofs_excludes_stubs(client, app):
    edges = fleet(client)
    drive(client, app, edges, 11)
    with app.state.rt.session() as session:
        proof = session.query(Proof).first()
        proof.chain_stub = False
        proof.tx_hash = "0x" + "1" * 64
        session.commit()

    response = client.get("/v1/proofs/on-chain?limit=1")
    assert response.status_code == 200
    proofs = response.json()
    assert len(proofs) == 1
    assert proofs[0]["tx_hash"] == "0x" + "1" * 64
    assert proofs[0]["device_id"] in {edge.device_id for edge in edges}


def test_health_and_backend_key(client):
    assert client.get("/v1/health/live").json() == {"status": "ok"}
    ready = client.get("/v1/health/ready").json()
    assert ready["status"] == "ok" and ready["engines"]["forecast"] == "stub"
    assert client.get("/v1/backend-key").json()["algorithm"] == "ed25519"


def test_feeder_state(client, app):
    edges = fleet(client, 2)
    drive(client, app, edges, 4, dip_from=100)
    state = client.get("/v1/feeders/FDR-01/state").json()
    assert state["gap_kw"] == pytest.approx(state["demand_kw"] - state["clean_supply_kw"])
    assert client.get("/v1/feeders/OTHER/state").status_code == 404
