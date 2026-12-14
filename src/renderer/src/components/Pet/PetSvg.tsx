import { PetState } from '../../shared/types'

interface PetSvgProps {
  state: PetState
}

export default function PetSvg({ state }: PetSvgProps) {
  const getEye = () => {
    switch (state) {
      case 'sleeping':
        return <path d="M 24.5 39.5 Q 27 42 29.5 39.5" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      case 'happy':
        return <path d="M 24.5 40.5 Q 27 37 29.5 40.5" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      case 'thinking':
        return (
          <g className="eye-pupil">
            <circle cx="25.2" cy="39.5" r="1.4" fill="#ffffff" />
            <circle cx="29.4" cy="39.5" r="1.4" fill="#ffffff" />
          </g>
        )
      case 'talking':
        return <ellipse className="eye-pupil" cx="27.2" cy="39.5" rx="2.7" ry="3.1" fill="#ffffff" />
      default:
        return <circle className="eye-pupil" cx="27.2" cy="39.5" r="2.6" fill="#ffffff" style={{ transformOrigin: '27.2px 39.5px' }} />
    }
  }

  return (
    <svg width="80" height="80" viewBox="0 0 80 80" className="pet-svg">
      <defs>
        <linearGradient id="chouyu-pet-blue" x1="16" y1="36" x2="64" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-azure)" />
          <stop offset="100%" stopColor="var(--brand-mint)" />
        </linearGradient>
        <linearGradient id="chouyu-pet-coral" x1="22" y1="54" x2="63" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-coral)" />
          <stop offset="100%" stopColor="#ffb347" />
        </linearGradient>
      </defs>
      <circle cx="40" cy="42" r="30" fill="#ffffff" />
      <circle cx="40" cy="42" r="29.25" fill="none" stroke="rgba(0, 0, 0, 0.08)" strokeWidth="1.5" />
      {/* Interlocking fluid ChouYu brand mark (L3) */}
      <path
        d="M 18 42 C 21 31 35 28 45 34 C 52 38 56 46 62 50"
        fill="none"
        stroke="url(#chouyu-pet-blue)"
        strokeWidth="8.4"
        strokeLinecap="round"
      />
      <path
        d="M 22 48 C 30 56 43 56 50 47 C 54 42 58 36 62 34"
        fill="none"
        stroke="url(#chouyu-pet-coral)"
        strokeWidth="7.8"
        strokeLinecap="round"
      />
      {/* Head fill blend & expressive state-aware eye */}
      <circle cx="26.5" cy="40" r="6.8" fill="url(#chouyu-pet-blue)" />
      {getEye()}
      {state === 'sleeping' && (
        <g className="zzz-text" aria-hidden="true">
          <text x="53" y="23" fontSize="12" fontWeight="700" fill="var(--text-primary)" stroke="var(--bg-panel)" strokeWidth="2.5" paintOrder="stroke">z</text>
          <text x="61" y="15" fontSize="13" fontWeight="700" fill="var(--text-primary)" stroke="var(--bg-panel)" strokeWidth="2.5" paintOrder="stroke">Z</text>
        </g>
      )}
    </svg>
  )
}
