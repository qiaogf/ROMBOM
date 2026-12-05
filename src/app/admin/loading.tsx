export default function AdminLoading() {
  return (
    <div className="animate-pulse space-y-3" aria-label="Loading page">
      <div className="h-8 w-56 rounded bg-slate-200" />
      <div className="rounded border border-slate-200 bg-white p-3">
        <div className="mb-3 h-9 rounded bg-slate-100" />
        <div className="space-y-2">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-9 rounded bg-slate-100" />
          ))}
        </div>
      </div>
    </div>
  );
}
