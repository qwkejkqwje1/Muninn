// Силуэт ворона из прототипа дизайна (одна SVG-форма, currentColor).
export default function RavenLogo({ size = 44 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 60 58"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      className="raven-logo"
    >
      <path
        d="M0 18Q1 13 12 11Q22 0 32 11Q39 20 44 24L60 50L41 39L53 54L34 46L33 52L30 46Q16 44 13 28L11 32L12 18ZM15 13L19 12Q18 16 15 13M22 22Q33 25 46 40Q34 28 22 22"
        fillRule="evenodd"
      />
    </svg>
  )
}
