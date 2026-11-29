import { useEffect, useRef, useState } from 'react';

const SEEN_KEY = 'safepath.onboarding.v1';

interface Step {
  title: string;
  lead: string;
  points: string[];
}

const STEPS: Step[] = [
  {
    title: 'Welcome to SafePath',
    lead: 'SafePath suggests walking routes through Nashik ranked by how safe they look for the time you are travelling — not only by how short they are.',
    points: [
      'Each route gets a score out of 100, built from street lighting, open shops, incidents and nearby safe spots.',
      'The scores are estimates from public map data, never a guarantee of safety.',
      'Your start and end points are used for one request and are not stored or attached to your account.',
    ],
  },
  {
    title: 'Set where you are going',
    lead: 'Type a landmark or street in both fields, or pick points straight off the map.',
    points: [
      'Tap “Use my location” to start from where you are standing (permission is asked only then).',
      'Tap the map once to drop your start point, and again to drop your destination.',
      'Choose Now, Evening or Late night so the ranking matches the time you will actually walk.',
    ],
  },
  {
    title: 'Read the options honestly',
    lead: 'Up to three routes come back: Safest, Balanced and Fastest. Tap a card to highlight it on the map.',
    points: [
      'The big number is the safety score; the small line says how confident the data is.',
      '“Why” lists what drove the ranking — lighting coverage, open places, incidents, nearest safe spot.',
      'Missing data is printed as missing, so a low score never silently hides a data gap.',
    ],
  },
  {
    title: 'SOS is one tap',
    lead: 'The red SOS button is always on screen, and it tells you plainly whether anyone was actually reached.',
    points: [
      'Add a trusted contact first: SOS with no contact cannot alert anyone.',
      'One tap sends your location, or says that location was unavailable — it never pretends.',
      'A share link keeps updating for the SOS window, then the stored coordinates are deleted.',
    ],
  },
];

export function onboardingSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === 'done';
  } catch {
    return false;
  }
}

interface OnboardingProps {
  open: boolean;
  onClose: () => void;
}

/**
 * First-run walkthrough. It is deliberately short and about what the pilot can and
 * cannot do: a person who expects a guarantee is less safe than one who knows the
 * score is an estimate.
 */
export function Onboarding({ open, onClose }: OnboardingProps) {
  const [step, setStep] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    nextRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const current = STEPS[step] ?? STEPS[0]!;
  const last = step === STEPS.length - 1;

  const finish = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, 'done');
    } catch {
      // Not fatal: the walkthrough simply shows again next launch.
    }
    onClose();
  };

  return (
    <div className="sos-backdrop onboarding-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="sos-card onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-lead"
      >
        <div className="onboarding-top">
          <span className="onboarding-badge">Step {step + 1} of {STEPS.length}</span>
          <button type="button" className="onboarding-skip" onClick={finish}>
            Skip
          </button>
        </div>

        <div className="onboarding-art" aria-hidden="true">
          {step === 0 && (
            <svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="3">
              <path d="M32 6 52 14v18c0 12-8.5 21-20 26C20.5 53 12 44 12 32V14z" strokeLinejoin="round" />
              <path d="m23 32 6.5 6.5L42 25" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
          {step === 1 && (
            <svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="3">
              <circle cx="20" cy="20" r="6" />
              <path d="M20 41c0-7 6-9 12-9s12 2 12 9" strokeLinecap="round" />
              <path d="M44 14v20l8-6" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M14 50h36" strokeLinecap="round" strokeDasharray="4 5" />
            </svg>
          )}
          {step === 2 && (
            <svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="3">
              <rect x="10" y="10" width="44" height="44" rx="10" />
              <path d="M20 40c6-2 8-10 14-10s8 8 12 6" strokeLinecap="round" />
              <circle cx="20" cy="40" r="3.5" fill="currentColor" stroke="none" />
              <circle cx="46" cy="36" r="3.5" fill="currentColor" stroke="none" />
            </svg>
          )}
          {step === 3 && (
            <svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="3">
              <path d="M32 8a12 12 0 0 1 12 12c0 9-12 24-12 24S20 29 20 20A12 12 0 0 1 32 8Z" strokeLinejoin="round" />
              <circle cx="32" cy="20" r="4.5" />
              <path d="M32 52c8 0 14 2 14 5H18c0-3 6-5 14-5Z" strokeLinejoin="round" />
            </svg>
          )}
        </div>

        <h2 id="onboarding-title">{current.title}</h2>
        <p id="onboarding-lead" className="onboarding-lead">
          {current.lead}
        </p>

        <ul className="onboarding-points">
          {current.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>

        <div className="onboarding-dots" aria-hidden="true">
          {STEPS.map((_, index) => (
            <span key={index} className={`onboarding-dot${index === step ? ' current' : ''}`} />
          ))}
        </div>

        <div className="onboarding-actions">
          {step > 0 && (
            <button type="button" className="onboarding-back" onClick={() => setStep((value) => value - 1)}>
              Back
            </button>
          )}
          <button
            ref={nextRef}
            type="button"
            className="onboarding-next"
            onClick={() => (last ? finish() : setStep((value) => value + 1))}
          >
            {last ? 'Start using SafePath' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
