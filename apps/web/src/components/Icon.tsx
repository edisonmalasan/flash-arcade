const icons = {
  menu: <path d="M4 5h16M4 12h16M4 19h16" />,
  floor: (
    <>
      <path d="M12 9v6m-6-2h12l4 5v3H2v-3l4-5m-4 5h20M6 16h1" />
      <circle cx="12" cy="6" r="3" />
    </>
  ),
  friends: (
    <>
      <circle cx="9" cy="7" r="4" />
      <path d="M2 21v-2a7 6 0 0 1 14 0v2m0-18a4 4 0 0 1 0 8m2 3q4 1 4 7" />
    </>
  ),
  profile: (
    <>
      <circle cx="12" cy="7" r="4" />
      <path d="M4 21a8 7 0 1 1 16 0Z" />
    </>
  ),
  admin: <path d="M12 2 3 6v6q1 7 9 10 8-3 9-10V6zM8 12l3 3 5-6" />,
  play: <path d="M6 3 21 12 6 21Z" fill="currentColor" />,
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />,
  Web: (
    <>
      <circle cx="12" cy="12" r="10" />
      <ellipse cx="12" cy="12" rx="4" ry="10" />
      <path d="M2 12h20" />
    </>
  ),
  Desktop: (
    <>
      <rect x="2" y="4" width="20" height="14" rx="2" />
      <path d="M12 18v3m-5 0h10" />
    </>
  ),
  Android: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <path d="M11 18h2" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="13" height="13" rx="3" />
      <path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  search: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="m15 15 6 6" />
    </>
  ),
  next: <path d="m9 5 7 7-7 7" />,
  previous: <path d="m15 5-7 7 7 7" />,
  inspect: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 11v6m0-10v.2" />
    </>
  ),
  close: <path d="m5 5 14 14M19 5 5 19" />,
  reset: <path d="M3 10a9 9 0 1 1 2 8M3 4v6h6" />,
  logout: <path d="M10 3H4v18h6m-1-9h13m-5-5 5 5-5 5" />,
  fullscreen: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  fullscreenExit: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
};

export function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      className="icon"
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}
