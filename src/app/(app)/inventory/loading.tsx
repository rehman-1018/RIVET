export default function InventoryLoading() {
  return (
    <div className="space-y-4">
      <div className="h-16 animate-pulse rounded-card bg-elevated/55" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="h-24 animate-pulse rounded-card bg-elevated/45" />
        <div className="h-24 animate-pulse rounded-card bg-elevated/45" />
        <div className="h-24 animate-pulse rounded-card bg-elevated/45" />
        <div className="h-24 animate-pulse rounded-card bg-elevated/45" />
      </div>
      <div className="h-72 animate-pulse rounded-card bg-elevated/40" />
    </div>
  );
}
