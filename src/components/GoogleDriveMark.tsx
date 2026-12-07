export function GoogleDriveMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg aria-label="Google Drive" role="img" viewBox="0 0 48 48" className={className}>
      <path fill="#4285F4" d="M21 5h10L15 34H5z" />
      <path fill="#34A853" d="M21 5h10l17 29H38z" />
      <path fill="#FBBC04" d="M5 34h43l-5 9H10z" />
      <path fill="#fff" d="m16 33 10-17 10 17z" />
    </svg>
  );
}
