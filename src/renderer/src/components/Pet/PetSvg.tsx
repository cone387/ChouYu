import { PetState } from '../../shared/types'

interface PetSvgProps {
  state: PetState
}

export default function PetSvg({ state }: PetSvgProps) {
  const getMouth = () => {
    switch (state) {
      case 'thinking':
        return <path d="M 32 52 Q 36 50 40 52 Q 44 50 48 52" stroke="var(--on-accent)" fill="none" strokeWidth="2.2" strokeLinecap="round" />
      case 'talking':
        return <ellipse cx="40" cy="53" rx="4.2" ry="3.2" fill="var(--on-accent)" />
      case 'sleeping':
        return <path d="M 36 52 Q 40 54.5 44 52" stroke="var(--on-accent)" fill="none" strokeWidth="1.8" strokeLinecap="round" />
      case 'happy':
        return <path d="M 30 50 Q 40 60 50 50" stroke="var(--on-accent)" fill="none" strokeWidth="2.2" strokeLinecap="round" />
      default:
        return <path d="M 32 52 Q 40 58 48 52" stroke="var(--on-accent)" fill="none" strokeWidth="2.2" strokeLinecap="round" />
    }
  }

  const getEyes = () => {
    switch (state) {
      case 'sleeping':
        return (
          <>
            <path d="M 25 38 Q 30 41 35 38" stroke="var(--on-accent)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            <path d="M 45 38 Q 50 41 55 38" stroke="var(--on-accent)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
          </>
        )
      case 'happy':
        return (
          <>
            <path d="M 25 39 Q 30 33 35 39" stroke="var(--on-accent)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            <path d="M 45 39 Q 50 33 55 39" stroke="var(--on-accent)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
          </>
        )
      default:
        return (
          <>
            <ellipse cx="30" cy="38" rx="4.2" ry="5.2" fill="#ffffff" stroke="color-mix(in srgb, var(--on-accent) 26%, rgba(0, 0, 0, 0.24))" strokeWidth="1" />
            <ellipse cx="50" cy="38" rx="4.2" ry="5.2" fill="#ffffff" stroke="color-mix(in srgb, var(--on-accent) 26%, rgba(0, 0, 0, 0.24))" strokeWidth="1" />
            <circle className="eye-pupil" cx="30" cy="39" r="2.4" fill="#1e1e24" />
            <circle className="eye-pupil" cx="50" cy="39" r="2.4" fill="#1e1e24" />
            <circle cx="31" cy="37.6" r="0.85" fill="#ffffff" />
            <circle cx="51" cy="37.6" r="0.85" fill="#ffffff" />
          </>
        )
    }
  }

  return (
    <svg width="80" height="80" viewBox="0 0 80 80" className="pet-svg">
      <circle cx="40" cy="44" r="28" fill="var(--accent)" />
      <circle cx="40" cy="44" r="27.25" fill="none" stroke="color-mix(in srgb, var(--on-accent) 16%, transparent)" strokeWidth="1.5" />
      <ellipse cx="33" cy="27" rx="9" ry="4.5" fill="color-mix(in srgb, var(--on-accent) 10%, transparent)" transform="rotate(-18 33 27)" />
      {getEyes()}
      {getMouth()}
      <circle cx="23.5" cy="47.5" r="4" fill="rgba(255, 118, 134, 0.36)" />
      <circle cx="56.5" cy="47.5" r="4" fill="rgba(255, 118, 134, 0.36)" />
      {state === 'sleeping' && (
        <g className="zzz-text" aria-hidden="true">
          <text x="53" y="25" fontSize="12" fontWeight="700" fill="var(--text-primary)" stroke="var(--bg-panel)" strokeWidth="2.5" paintOrder="stroke">z</text>
          <text x="61" y="17" fontSize="13" fontWeight="700" fill="var(--text-primary)" stroke="var(--bg-panel)" strokeWidth="2.5" paintOrder="stroke">Z</text>
        </g>
      )}
    </svg>
  )
}
