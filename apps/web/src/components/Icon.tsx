const icons = {
  floor: (
    <path
      fill="currentColor"
      stroke="none"
      d="M9 1h6v2h2v6h-2v2h-2v4h6v2h3v6H2v-6h3v-2h6v-4H9V9H7V3h2zm1 3v3h2V6h2V4zM5 19v2h14v-2z"
      fillRule="evenodd"
    />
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
  star: (
    <path
      fill="currentColor"
      stroke="none"
      d="M10 1h4v4h2v3h7v4h-3v2h-3v3h2v6h-4v-2H9v2H5v-6h2v-3H4v-2H1V8h7V5h2z"
    />
  ),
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
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}
