// SERVER-ONLY: imported only from server actions (never from a client component).
import { adminClient } from '@/db';

/**
 * Removes a stored evidence object that never got a metadata row (the database refused it after the upload).
 * Users have NO delete permission on the evidence bucket (evidence is write-once), so this uses the server's service role.
 * Safety: only paths of the exact shape '<incident uuid>/<file>' are accepted, and nothing is deleted if ANY evidence row references the path.
 * Best effort: if the service key is not configured the orphan stays; it is unreachable (no metadata row, no read policy match for outsiders).
 */
export async function removeOrphanedEvidenceObject(path: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]{1,200}$/.test(path) || path.includes('..')) return false;
  try {
    const c = adminClient();
    const { data } = await c.from('evidence').select('id').eq('storage_path', path).maybeSingle();
    if (data) return false;
    const { error } = await c.storage.from('evidence').remove([path]);
    return !error;
  } catch { return false; }
}
