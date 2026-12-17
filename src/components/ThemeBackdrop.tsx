import type { ThemeId } from '../../shared/themes';

export function ThemeBackdrop({ theme }: { theme: ThemeId }) {
  return (
    <div className={`theme-backdrop theme-backdrop--${theme}`} aria-hidden="true">
      <div className="theme-fx theme-fx--primary" />
      <div className="theme-fx theme-fx--secondary" />
      <div className="theme-fx theme-fx--vignette" />

      {theme === 'classified' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" strokeWidth="0.35" fill="none" opacity="0.42">
            <path d="M 3 10 L 3 3 L 10 3" />
            <path d="M 90 3 L 97 3 L 97 10" />
            <path d="M 3 90 L 3 97 L 10 97" />
            <path d="M 90 97 L 97 97 L 97 90" />
            <line x1="50" y1="2" x2="50" y2="5.5" />
            <line x1="50" y1="94.5" x2="50" y2="98" />
            <line x1="2" y1="50" x2="5.5" y2="50" />
            <line x1="94.5" y1="50" x2="98" y2="50" />
          </g>
        </svg>
      )}

      {theme === 'fantasy' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" fill="none" opacity="0.55">
            <rect x="2.2" y="2.2" width="95.6" height="95.6" strokeWidth="0.35" />
            <rect x="3.8" y="3.8" width="92.4" height="92.4" strokeWidth="0.18" />
            <path d="M 2.2 12 C 6 12 12 6 12 2.2" strokeWidth="0.45" />
            <path d="M 88 2.2 C 88 6 94 12 97.8 12" strokeWidth="0.45" />
            <path d="M 2.2 88 C 6 88 12 94 12 97.8" strokeWidth="0.45" />
            <path d="M 88 97.8 C 88 94 94 88 97.8 88" strokeWidth="0.45" />
            <polygon points="50,1.2 51.6,3 50,4.8 48.4,3" fill="currentColor" stroke="none" />
            <polygon points="50,95.2 51.6,97 50,98.8 48.4,97" fill="currentColor" stroke="none" />
          </g>
        </svg>
      )}

      {theme === 'cyberpunk' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" fill="none" opacity="0.55">
            <path d="M 2 14 L 2 6 L 6 2 L 22 2" strokeWidth="0.45" />
            <path d="M 78 2 L 94 2 L 98 6 L 98 14" strokeWidth="0.45" />
            <path d="M 2 86 L 2 94 L 6 98 L 22 98" strokeWidth="0.45" />
            <path d="M 78 98 L 94 98 L 98 94 L 98 86" strokeWidth="0.45" />
            <line x1="2" y1="22" x2="2" y2="34" stroke="#ec4899" strokeWidth="0.7" />
            <line x1="98" y1="66" x2="98" y2="78" stroke="#ec4899" strokeWidth="0.7" />
          </g>
        </svg>
      )}

      {theme === 'arcade' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g fill="currentColor" opacity="0.45">
            <rect x="2" y="2" width="12" height="1.2" />
            <rect x="2" y="2" width="1.2" height="10" />
            <rect x="86" y="2" width="12" height="1.2" />
            <rect x="96.8" y="2" width="1.2" height="10" />
            <rect x="2" y="96.8" width="12" height="1.2" />
            <rect x="2" y="88" width="1.2" height="10" />
            <rect x="86" y="96.8" width="12" height="1.2" />
            <rect x="96.8" y="88" width="1.2" height="10" />
            <rect x="4" y="4" width="2.2" height="2.2" fill="#4ade80" />
            <rect x="93.8" y="4" width="2.2" height="2.2" fill="#f43f5e" />
            <rect x="4" y="93.8" width="2.2" height="2.2" fill="#f43f5e" />
            <rect x="93.8" y="93.8" width="2.2" height="2.2" fill="#4ade80" />
          </g>
        </svg>
      )}

      {theme === 'speakeasy' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" fill="none" opacity="0.58">
            <rect x="2" y="2" width="96" height="96" strokeWidth="0.35" />
            <rect x="4" y="4" width="92" height="92" strokeWidth="0.18" />
            {/* Art Deco stepped Gatsby corners */}
            <path d="M 2 11 L 7 11 L 7 7 L 11 7 L 11 2" strokeWidth="0.4" />
            <path d="M 98 11 L 93 11 L 93 7 L 89 7 L 89 2" strokeWidth="0.4" />
            <path d="M 2 89 L 7 89 L 7 93 L 11 93 L 11 98" strokeWidth="0.4" />
            <path d="M 98 89 L 93 89 L 93 93 L 89 93 L 89 98" strokeWidth="0.4" />
            {/* Sunburst fan accents top & bottom */}
            <path d="M 42 2 L 50 7 L 58 2 M 46 2 L 50 7 L 54 2 M 50 2 L 50 7" strokeWidth="0.22" />
            <path d="M 42 98 L 50 93 L 58 98 M 46 98 L 50 93 L 54 98 M 50 98 L 50 93" strokeWidth="0.22" />
          </g>
        </svg>
      )}

      {theme === 'scifi' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" fill="none" opacity="0.5">
            <path d="M 2.5 12 L 2.5 2.5 L 14 2.5" strokeWidth="0.4" />
            <path d="M 86 2.5 L 97.5 2.5 L 97.5 12" strokeWidth="0.4" />
            <path d="M 2.5 88 L 2.5 97.5 L 14 97.5" strokeWidth="0.4" />
            <path d="M 86 97.5 L 97.5 97.5 L 97.5 88" strokeWidth="0.4" />
            {/* Calibrated side telemetry ticks */}
            <path
              d="M 2.5 24 h 2.2 M 2.5 32 h 1.4 M 2.5 40 h 1.4 M 2.5 48 h 2.8 M 2.5 56 h 1.4 M 2.5 64 h 1.4 M 2.5 72 h 2.2"
              strokeWidth="0.28"
            />
            <path
              d="M 97.5 24 h -2.2 M 97.5 32 h -1.4 M 97.5 40 h -1.4 M 97.5 48 h -2.8 M 97.5 56 h -1.4 M 97.5 64 h -1.4 M 97.5 72 h -2.2"
              strokeWidth="0.28"
            />
          </g>
        </svg>
      )}

      {theme === 'occult' && (
        <svg className="theme-frame-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <g stroke="currentColor" fill="none" opacity="0.58">
            <rect x="2.5" y="2.5" width="95" height="95" rx="2" strokeWidth="0.3" />
            <rect x="4.5" y="4.5" width="91" height="91" rx="1.4" strokeWidth="0.16" strokeDasharray="1.2 1" />
            {/* Four corner 4-point stars */}
            <path d="M 7 4.8 L 7.5 6.5 L 9.2 7 L 7.5 7.5 L 7 9.2 L 6.5 7.5 L 4.8 7 L 6.5 6.5 Z" fill="currentColor" stroke="none" />
            <path d="M 93 4.8 L 93.5 6.5 L 95.2 7 L 93.5 7.5 L 93 9.2 L 92.5 7.5 L 90.8 7 L 92.5 6.5 Z" fill="currentColor" stroke="none" />
            <path d="M 7 90.8 L 7.5 92.5 L 9.2 93 L 7.5 93.5 L 7 95.2 L 6.5 93.5 L 4.8 93 L 6.5 92.5 Z" fill="currentColor" stroke="none" />
            <path d="M 93 90.8 L 93.5 92.5 L 95.2 93 L 93.5 93.5 L 93 95.2 L 92.5 93.5 L 90.8 93 L 92.5 92.5 Z" fill="currentColor" stroke="none" />
            {/* Crescent accent top center */}
            <circle cx="50" cy="4.2" r="1.4" strokeWidth="0.28" />
            <circle cx="50" cy="95.8" r="1.4" strokeWidth="0.28" />
          </g>
        </svg>
      )}
    </div>
  );
}
