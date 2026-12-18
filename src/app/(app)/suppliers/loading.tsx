export default function SuppliersLoading() {
  return (
    <div className="space-y-4">
      <div className="h-16 animate-pulse rounded-card bg-elevated/55" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-44 animate-pulse rounded-card bg-elevated/45" />
        <div className="h-44 animate-pulse rounded-card bg-elevated/45" />
      </div>
    </div>
  );
}
