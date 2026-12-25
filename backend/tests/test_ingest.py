from app.db.models import Anomaly, Device, Reading
from app.trust.rate_limiter import RateLimiter

from .helpers import at


def codes(client):
    return [a["detail"]["code"] for a in client.get("/v1/security/anomalies").json()]


def error_code(response):
    return response.json()["error"]["code"]


def test_register_flow(client, make_edge):
    edge = make_edge("EV-001")
    again = edge.register()
    assert again.status_code == 201
    assert client.get("/v1/devices/EV-001").json()["trust_score"] == 1.0


def test_register_bad_token_and_bad_key(client, make_edge):
    edge = make_edge("EV-001")
    other = type(edge)("EV-002", client)
    assert other.register(token="wrong").status_code == 401
    assert error_code(other.register(token="wrong")) == "BAD_ENROLLMENT_TOKEN"
    other.public = "AAAA"
    response = other.register()
    assert response.status_code == 422
    assert error_code(response) == "BAD_PUBLIC_KEY"


def test_register_different_key_conflicts(client, make_edge):
    edge = make_edge("EV-001")
    imposter = type(edge)("EV-001", client)
    response = imposter.register()
    assert response.status_code == 409
    assert error_code(response) == "DEVICE_EXISTS"


def test_accepts_valid_reading_and_stores_it(client, make_edge, app):
    edge = make_edge("EV-001")
    response = edge.send(at(0), 4.0)
    assert response.status_code == 202
    with app.state.rt.session() as s:
        row = s.query(Reading).one()
        assert row.kw == 4.0 and row.verified is True


def test_unknown_device_rejected(client, make_edge):
    ghost = type(make_edge("EV-001"))("GHOST-1", client)
    response = ghost.send(at(0), 1.0)
    assert response.status_code == 403
    assert error_code(response) == "UNKNOWN_DEVICE"
    assert codes(client) == ["UNKNOWN_DEVICE"]


def test_forged_signature_rejected_and_not_penalized(client, make_edge):
    victim = make_edge("EV-001")
    attacker = type(victim)("EV-001", client)
    response = attacker.send(at(0), 1.0)
    assert response.status_code == 401
    assert error_code(response) == "BAD_SIGNATURE"
    assert client.get("/v1/devices/EV-001").json()["trust_score"] == 1.0


def test_tampered_payload_rejected(client, make_edge):
    edge = make_edge("EV-001")
    message = edge.reading(at(0), 2.0)
    message["kw"] = 0.1
    response = client.post("/v1/readings", json=message)
    assert error_code(response) == "BAD_SIGNATURE"


def test_replay_rejected(client, make_edge):
    edge = make_edge("EV-001")
    message = edge.reading(at(0), 2.0)
    assert client.post("/v1/readings", json=message).status_code == 202
    response = client.post("/v1/readings", json=message)
    assert response.status_code == 409
    assert error_code(response) == "REPLAY"


def test_old_replay_rejected_by_clock_skew(client, make_edge):
    edge = make_edge("EV-001")
    old = edge.reading(at(0), 2.0)
    assert client.post("/v1/readings", json=old).status_code == 202
    assert edge.send(at(10), 2.0).status_code == 202
    response = client.post("/v1/readings", json=edge.reading(at(0), 2.0))
    assert error_code(response) == "CLOCK_SKEW"


def test_stale_key_version_rejected(client, make_edge):
    edge = make_edge("EV-001")
    edge.key_version = 2
    assert error_code(edge.send(at(0), 1.0)) == "STALE_KEY"


def test_out_of_range_rejected_and_penalized(client, make_edge):
    edge = make_edge("EV-001", rated_kw=10.0)
    response = edge.send(at(0), 50.0)
    assert response.status_code == 422
    assert error_code(response) == "OUT_OF_RANGE"
    assert client.get("/v1/devices/EV-001").json()["trust_score"] == 0.85


def test_bad_schema_rejected(client, make_edge):
    make_edge("EV-001")
    assert error_code(client.post("/v1/readings", json={"device_id": "EV-001"})) == "BAD_SCHEMA"
    assert error_code(client.post("/v1/readings", json=[1, 2])) == "BAD_SCHEMA"
    assert error_code(client.post("/v1/readings", content="not json")) == "BAD_SCHEMA"


def test_rate_limit(app_factory):
    from fastapi.testclient import TestClient

    from .helpers import Edge

    app = app_factory(rate_limit_per_device_per_min=3)
    with TestClient(app) as client:
        edge = Edge("EV-001", client)
        edge.register()
        results = [edge.send(at(0), 1.0).status_code for _ in range(5)]
        assert results == [202, 202, 202, 429, 429]


def test_quarantined_device_blocked_and_release(client, make_edge, app):
    edge = make_edge("EV-001")
    with app.state.rt.session() as s:
        s.get(Device, "EV-001").status = "quarantined"
        s.commit()
    assert error_code(edge.send(at(0), 1.0)) == "DEVICE_BLOCKED"
    summary = client.get("/v1/security/summary").json()
    assert summary["quarantined_devices"] == ["EV-001"]
    released = client.post("/v1/security/quarantine/EV-001/release")
    assert released.json()["status"] == "active"
    assert edge.send(at(0), 1.0).status_code == 202


def test_manual_quarantine(client, make_edge):
    make_edge("EV-001")
    quarantined = client.post("/v1/security/quarantine/EV-001")
    assert quarantined.status_code == 200
    assert quarantined.json()["status"] == "quarantined"

    already_quarantined = client.post("/v1/security/quarantine/EV-001")
    assert already_quarantined.status_code == 409


def test_repeated_floods_quarantine_device(client, make_edge):
    edge = make_edge("EV-001", rated_kw=10.0)
    for _ in range(5):
        edge.send(at(0), 99.0)
    device = client.get("/v1/devices/EV-001").json()
    assert device["status"] == "quarantined"


def test_revoked_device_blocked(client, make_edge):
    edge = make_edge("EV-001")
    assert client.post("/v1/devices/EV-001/revoke", json={"reason": "stolen"}).json()["status"] == "revoked"
    assert error_code(edge.send(at(0), 1.0)) == "DEVICE_BLOCKED"


def test_rejections_publish_attack_events(client, make_edge, app):
    victim = make_edge("EV-001")
    attacker = type(victim)("EV-001", client)
    attacker.send(at(0), 1.0)
    kinds = [m["type"] for m in app.state.rt.bus.history]
    assert "attack_blocked" in kinds and "reading_rejected" in kinds and "anomaly" in kinds
    blocked = [m for m in app.state.rt.bus.history if m["type"] == "attack_blocked"][0]
    assert blocked["payload"] == {"scenario": "forged_signature", "reason": "bad_signature"}


def test_rate_limiter_window():
    now = [0.0]
    limiter = RateLimiter(2, 60.0, clock=lambda: now[0])
    assert limiter.allow("a") and limiter.allow("a") and not limiter.allow("a")
    now[0] = 61.0
    assert limiter.allow("a")


def test_every_rejection_writes_anomaly(client, make_edge, app):
    edge = make_edge("EV-001")
    edge.send(at(0), 99.0)
    with app.state.rt.session() as s:
        assert s.query(Anomaly).count() == 1
