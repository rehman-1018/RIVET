import { getTranslations, type RivetLocale } from '@/lib/i18n-core';

export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="RIVET" className="shrink-0">
      <defs>
        <linearGradient id="rivetLogoBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#101B30" />
          <stop offset="100%" stopColor="#2864B8" />
        </linearGradient>
      </defs>
      <rect width="31" height="31" x="0.5" y="0.5" rx="8" fill="url(#rivetLogoBg)" stroke="#65B5FF" strokeOpacity="0.45" />
      <path
        d="M11 8.5v15M11 8.5h5.8a4.2 4.2 0 0 1 0 8.4H11M16.2 16.9 21.5 23.5"
        fill="none"
        stroke="#F1F6FF"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="22.5" cy="9.5" r="2.2" fill="#A9C9FF" />
    </svg>
  );
}

/** Custom AI Bot / Bird Mascot icon for Scout, matching RIVET's signature blue & warm accent palette. */
export function ScoutMascotIcon({ size = 20, className = 'h-[18px] w-[18px] shrink-0' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Warm orange breast / throat */}
      <path
        d="M27.5 43.5C31.5 47.2 38.8 47.4 43.8 43.2C47.5 40.1 49.4 36.7 50.6 33.8L41.5 31.8L29.5 38.2L27.5 43.5Z"
        fill="#F58220"
      />
      {/* Sky-blue swept 3-feather wing, crested head, and beak */}
      <path
        d="M9.5 17.5C15.5 22.8 24.5 25.5 31.8 27.6C30.2 24.2 30.8 21.8 33.6 19.6L29.6 18.8C32.4 17.6 36.2 17.8 39.2 19.2L37.4 16.5C44.8 16.2 51.8 21.5 52.8 29.2L57.5 33.4L51.6 34.4C49.6 34.8 48.2 33.8 47.1 32.8C45.2 34.8 41.2 37.2 38.2 38.8C34.2 40.8 32.5 43.2 28.4 44.2C24.2 43.2 21.8 41.8 19.6 40.2C21.8 39.5 23.6 38.2 25.2 36.8C20.2 36.8 15.8 34.8 13.2 31.6C16.2 32.0 19.0 31.2 21.2 29.6C16.2 29.0 11.4 24.8 9.5 17.5Z"
        fill="#2AA3DF"
      />
      {/* Warm orange eyebrow streak */}
      <path d="M32.8 23.2C36.8 22.2 40.6 22.6 43.2 24.2C41.2 25.4 37.4 25.0 32.8 23.2Z" fill="#F58220" />
      {/* Expressive glossy dark eye + specular highlight */}
      <circle cx="44.2" cy="28.6" r="4.1" fill="#0F2137" />
      <circle cx="45.6" cy="27.2" r="1.45" fill="#FFFFFF" />
    </svg>
  );
}

export function Wordmark({
  dark = true,
  adaptive = false,
  tagline = true,
  locale = 'en',
}: {
  dark?: boolean;
  adaptive?: boolean;
  tagline?: boolean;
  locale?: RivetLocale;
}) {
  const titleCls = adaptive ? 'text-ink' : dark ? 'text-[#F1F6FF]' : 'text-[#17263B]';
  const subCls = adaptive ? 'text-cobalttext' : dark ? 'text-[#A9C9FF]' : 'text-[#586B83]';
  const sub = getTranslations(locale).common.brandSubtitle;
  return (
    <div className="flex items-center gap-3">
      <LogoMark />
      <div className="leading-none">
        <div className={`text-[16px] font-extrabold tracking-wordmark ${titleCls}`}>RIVET</div>
        {tagline && (
          <div className={`mt-1 text-[9.5px] font-semibold uppercase leading-[1.2] tracking-[0.11em] ${subCls}`}>
            {sub}
          </div>
        )}
      </div>
    </div>
  );
}
