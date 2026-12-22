import { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  KeyRound,
  LoaderCircle,
  ScanLine,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { Device, DeviceCategory } from '../types';

type DeviceOption = {
  label: string;
  category: DeviceCategory;
  prefix: string;
  baselineKw: number;
};

const DEVICE_OPTIONS: DeviceOption[] = [
  { label: 'EV Charger', category: 'EV Charger', prefix: 'EV', baselineKw: 7.2 },
  { label: 'Smart AC', category: 'Air Conditioner', prefix: 'AC', baselineKw: 2.4 },
  { label: 'Solar Inverter', category: 'Inverter', prefix: 'INV', baselineKw: 5.0 },
  { label: 'Smart Plug', category: 'Smart Plug', prefix: 'PLUG', baselineKw: 1.0 },
];

const STEPS = ['Device type', 'Device ID', 'Enrollment', 'Security'];

interface ConnectDeviceModalProps {
  existingDeviceIds: string[];
  onClose: () => void;
  onConnected: (device: Device) => void;
}

function createConnectedDevice(option: DeviceOption, deviceId: string): Device {
  const isFlexResource = option.category !== 'Smart Plug';
  return {
    id: deviceId,
    name: deviceId,
    ownerId: 'OWN-001',
    category: option.category,
    feeder: 'FDR-01',
    currentPowerKw: 0,
    previousPowerKw: null,
    baselinePowerKw: option.baselineKw,
    flexibleCapacityKw: isFlexResource ? Math.round(option.baselineKw * 0.4 * 100) / 100 : 0.3,
    targetReductionKw: 0,
    appliedReductionKw: 0,
    status: 'online',
    currentAction: 'Connected locally · awaiting telemetry',
    trustStatus: 'verified',
    lastSeen: new Date().toISOString(),
    optIn: true,
    localOnly: true,
  };
}

export function ConnectDeviceModal({
  existingDeviceIds,
  onClose,
  onConnected,
}: ConnectDeviceModalProps) {
  const [step, setStep] = useState(1);
  const [deviceType, setDeviceType] = useState(DEVICE_OPTIONS[0].label);
  const [deviceId, setDeviceId] = useState('');
  const [enrollmentToken, setEnrollmentToken] = useState('');
  const [scanComplete, setScanComplete] = useState(false);
  const [cryptoPhase, setCryptoPhase] = useState(0);
  const [error, setError] = useState('');

  const selectedOption =
    DEVICE_OPTIONS.find((option) => option.label === deviceType) ?? DEVICE_OPTIONS[0];
  const normalizedId = deviceId.trim().toUpperCase();
  const idIsValid = /^[A-Z0-9][A-Z0-9_-]{1,63}$/.test(normalizedId);
  const idAlreadyExists = existingDeviceIds.some((id) => id.toUpperCase() === normalizedId);

  useEffect(() => {
    if (step !== 3) return;
    setScanComplete(false);
    const timer = window.setTimeout(() => setScanComplete(true), 1400);
    return () => window.clearTimeout(timer);
  }, [step]);

  useEffect(() => {
    if (step !== 4) return;
    setCryptoPhase(0);
    const timers: number[] = [];
    timers.push(window.setTimeout(() => setCryptoPhase(1), 1000));
    timers.push(window.setTimeout(() => setCryptoPhase(2), 2100));
    timers.push(
      window.setTimeout(() => {
        onConnected(createConnectedDevice(selectedOption, normalizedId));
        onClose();
      }, 3150)
    );
    return () => timers.forEach(window.clearTimeout);
  }, [step, selectedOption, normalizedId, onConnected, onClose]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && step < 4) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [step, onClose]);

  const goNext = () => {
    setError('');
    if (step === 2) {
      if (!idIsValid) {
        setError('Enter an ID with at least 2 letters or numbers.');
        return;
      }
      if (idAlreadyExists) {
        setError('That device ID is already in your fleet.');
        return;
      }
    }
    if (step === 3 && !enrollmentToken.trim()) {
      setError('Enter the enrollment token to continue.');
      return;
    }
    setStep((current) => Math.min(current + 1, 4));
  };

  const goBack = () => {
    setError('');
    setStep((current) => Math.max(current - 1, 1));
  };

  const tokenPlaceholder =
    selectedOption.prefix === 'EV'
      ? 'EV-011'
      : selectedOption.prefix === 'AC'
        ? 'AC-005'
        : selectedOption.prefix === 'INV'
          ? 'INV-001'
          : 'PLUG-001';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#030712]/80 p-4 backdrop-blur-md"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && step < 4) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-device-title"
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#1E3A5F] bg-[#0B1220] shadow-[0_0_70px_rgba(14,165,233,0.16)]"
      >
        <header className="flex items-start justify-between border-b border-[#1E293B] px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#0EA5E9]/10 text-[#38BDF8] shadow-[0_0_22px_rgba(14,165,233,0.15)]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 id="connect-device-title" className="text-lg font-semibold text-white">
                Connect a device
              </h2>
              <p className="mt-0.5 text-xs text-[#94A3B8]">Secure VPP onboarding · demo mode</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={step === 4}
            onClick={onClose}
            className="rounded-lg p-2 text-[#64748B] transition hover:bg-[#172033] hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="px-6 pt-5">
          <div className="grid grid-cols-4 gap-2">
            {STEPS.map((label, index) => {
              const stepNumber = index + 1;
              const complete = stepNumber < step;
              const active = stepNumber === step;
              return (
                <div key={label} className="space-y-2">
                  <div
                    className={`h-1 rounded-full transition-colors ${
                      complete || active ? 'bg-[#38BDF8] shadow-[0_0_12px_rgba(56,189,248,0.6)]' : 'bg-[#1E293B]'
                    }`}
                  />
                  <p className={`text-[10px] ${active ? 'text-[#7DD3FC]' : 'text-[#64748B]'}`}>
                    {label}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="min-h-[280px] px-6 py-7">
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#38BDF8]">Step 1 of 4</p>
                <h3 className="mt-2 text-xl font-semibold text-white">What are we connecting?</h3>
                <p className="mt-1 text-sm text-[#94A3B8]">Choose a device to enroll into Alice&apos;s VPP fleet.</p>
              </div>
              <label className="block space-y-2 text-xs font-medium text-[#CBD5E1]">
                Device type
                <select
                  value={deviceType}
                  onChange={(event) => setDeviceType(event.target.value)}
                  className="w-full rounded-xl border border-[#334155] bg-[#070D18] px-4 py-3 text-sm text-white outline-none transition focus:border-[#38BDF8] focus:ring-2 focus:ring-[#0EA5E9]/20"
                >
                  {DEVICE_OPTIONS.map((option) => (
                    <option key={option.label} value={option.label}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <span className="block font-normal text-[#64748B]">
                  {selectedOption.prefix} device · Owner-controlled VPP access
                </span>
              </label>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#38BDF8]">Step 2 of 4</p>
                <h3 className="mt-2 text-xl font-semibold text-white">Name your device</h3>
                <p className="mt-1 text-sm text-[#94A3B8]">Use a unique ID to identify it in your fleet.</p>
              </div>
              <label className="block space-y-2 text-xs font-medium text-[#CBD5E1]">
                Device ID
                <input
                  autoFocus
                  value={deviceId}
                  onChange={(event) => setDeviceId(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') goNext();
                  }}
                  placeholder={tokenPlaceholder}
                  maxLength={64}
                  className="w-full rounded-xl border border-[#334155] bg-[#070D18] px-4 py-3 font-mono text-sm text-white outline-none transition placeholder:text-[#475569] focus:border-[#38BDF8] focus:ring-2 focus:ring-[#0EA5E9]/20"
                />
              </label>
              <div className="rounded-lg border border-[#1E3A5F]/70 bg-[#0EA5E9]/5 p-3 text-xs text-[#94A3B8]">
                Example for this device type: <span className="font-mono text-[#7DD3FC]">{tokenPlaceholder}</span>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-5">
              <div>
                <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#38BDF8]">Step 3 of 4</p>
                <h3 className="mt-2 text-xl font-semibold text-white">Enroll your hardware</h3>
              </div>
              <div className="relative overflow-hidden rounded-xl border border-[#1E3A5F] bg-[#07111F] p-5">
                <div className="absolute inset-x-0 top-0 h-px animate-pulse bg-gradient-to-r from-transparent via-[#38BDF8] to-transparent" />
                <div className="flex items-center gap-3">
                  {scanComplete ? (
                    <CircleCheck className="h-5 w-5 text-[#34D399]" />
                  ) : (
                    <ScanLine className="h-5 w-5 animate-pulse text-[#38BDF8]" />
                  )}
                  <div>
                    <p className="text-sm font-medium text-[#E2E8F0]">
                      {scanComplete ? 'Hardware detected' : 'Scanning for hardware...'}
                    </p>
                    <p className="mt-1 text-xs text-[#64748B]">
                      {scanComplete ? `${deviceType} · ${normalizedId}` : 'Searching for a secure local handshake'}
                    </p>
                  </div>
                  {!scanComplete && <LoaderCircle className="ml-auto h-4 w-4 animate-spin text-[#38BDF8]" />}
                </div>
              </div>
              {scanComplete && (
                <label className="block space-y-2 text-xs font-medium text-[#CBD5E1]">
                  Enrollment Token
                  <input
                    autoFocus
                    type="password"
                    value={enrollmentToken}
                    onChange={(event) => setEnrollmentToken(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') goNext();
                    }}
                    placeholder="Paste your device enrollment token"
                    className="w-full rounded-xl border border-[#334155] bg-[#070D18] px-4 py-3 font-mono text-sm text-white outline-none transition placeholder:font-sans placeholder:text-[#475569] focus:border-[#38BDF8] focus:ring-2 focus:ring-[#0EA5E9]/20"
                  />
                  <span className="block font-normal text-[#64748B]">
                    Demo only: this token is not sent to a backend.
                  </span>
                </label>
              )}
            </div>
          )}

          {step === 4 && (
            <div className="flex min-h-[250px] flex-col items-center justify-center text-center">
              <div className="relative mb-6 flex h-20 w-20 items-center justify-center rounded-full border border-[#38BDF8]/30 bg-[#0EA5E9]/10 text-[#38BDF8] shadow-[0_0_36px_rgba(14,165,233,0.2)]">
                {cryptoPhase < 2 ? (
                  <>
                    <KeyRound className="h-8 w-8" />
                    <span className="absolute inset-0 animate-ping rounded-full border border-[#38BDF8]/30" />
                  </>
                ) : (
                  <Check className="h-9 w-9 text-[#34D399]" />
                )}
              </div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#38BDF8]">
                Step 4 of 4 · Secure link
              </p>
              <h3 className={`mt-3 text-xl font-semibold ${cryptoPhase === 2 ? 'text-[#34D399]' : 'text-white'}`}>
                {cryptoPhase === 0
                  ? 'Generating Ed25519 Keypair...'
                  : cryptoPhase === 1
                    ? 'Signing Handshake...'
                    : 'Device Connected!'}
              </h3>
              <p className="mt-2 text-sm text-[#94A3B8]">
                {cryptoPhase === 2 ? `${normalizedId} is ready in your local fleet.` : 'Establishing a private device identity'}
              </p>
              <div className="mt-5 flex items-center gap-2 text-[10px] text-[#64748B]">
                <Sparkles className="h-3.5 w-3.5 text-[#38BDF8]" />
                Local demo handshake · no backend enrollment
              </div>
            </div>
          )}

          {error && <p role="alert" className="mt-4 text-xs text-[#FCA5A5]">{error}</p>}
        </div>

        <footer className="flex items-center justify-between border-t border-[#1E293B] px-6 py-4">
          {step === 1 ? (
            <button type="button" onClick={onClose} className="text-sm text-[#94A3B8] hover:text-white">
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={goBack}
              disabled={step === 4}
              className="inline-flex items-center gap-1 text-sm text-[#94A3B8] hover:text-white disabled:invisible"
            >
              <ChevronLeft className="h-4 w-4" />
              Back
            </button>
          )}

          {step < 4 && (
            <button
              type="button"
              onClick={goNext}
              disabled={step === 3 && (!scanComplete || !enrollmentToken.trim())}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0EA5E9] px-5 py-2.5 text-sm font-semibold text-white shadow-[0_0_20px_rgba(14,165,233,0.2)] transition hover:bg-[#0284C7] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {step === 3 ? 'Connect Device' : 'Continue'}
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
