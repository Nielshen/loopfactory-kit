/**
 * A files source for tests: fictitious files in memory and a simulated
 * transfer, so the Dateien page runs without an object store. The rules
 * mirror the module's sample rule: everyone sees their own files, owners and
 * admins see all of the organisation, readers upload and delete nothing.
 */
import { FilesApiError, type FilesApi, type FilesLimits, type FileView } from '@loopfactory/files/client';
import type { Session } from '@/api/gen';
import { createUploadQueue, type TransferEngine, type UploaderFactory } from '@/lib/uploads';

type Who = Pick<Session, 'user' | 'organisation' | 'roles'>;

const MiB = 1024 * 1024;

export const MOCK_LIMITS: FilesLimits = {
  maxFileBytes: 5 * 1024 * MiB,
  multipartThresholdBytes: 64 * MiB,
  partBytes: 16 * MiB,
  allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'text/csv', 'video/mp4', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};

const QUOTA_BYTES = 2 * 1024 * MiB;

function sample(now: number): FileView[] {
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600_000).toISOString();
  const file = (id: string, owner: string, name: string, size: number, type: string, hoursAgo: number): FileView => ({
    id,
    owner,
    name,
    size,
    type,
    status: 'ready',
    createdAt: at(hoursAgo),
    readyAt: at(hoursAgo),
  });
  return [
    file('8a1e0f52-3c1d-4a8e-9f00-0c1a2b3c4d01', 'u-mara', 'Angebot Nordwerk 2027.pdf', 1_240_000, 'application/pdf', 3),
    file('8a1e0f52-3c1d-4a8e-9f00-0c1a2b3c4d02', 'u-mara', 'Preisliste Q1.xlsx', 86_000, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 26),
    file('8a1e0f52-3c1d-4a8e-9f00-0c1a2b3c4d03', 'u-jonas', 'Messestand.mp4', 412_000_000, 'video/mp4', 50),
    file('8a1e0f52-3c1d-4a8e-9f00-0c1a2b3c4d04', 'u-jonas', 'Logo hell.png', 48_200, 'image/png', 98),
    file('8a1e0f52-3c1d-4a8e-9f00-0c1a2b3c4d05', 'u-lea', 'Notizen Kundentermin.txt', 3_100, 'text/plain', 7),
  ];
}

/** A mock `FilesApi` with its own little store; `uploaded` is what the simulated transfer fills. */
export function createMockFilesApi(session: Who, now: number = Date.now(), pageSize = 100): FilesApi & { readonly uploaded: Set<string> } {
  const files = new Map(sample(now).map((f) => [f.id, f]));
  const keys = new Map<string, string>();
  const uploaded = new Set<string>();
  const me = session.user.id;
  const admin = session.roles.includes('owner') || session.roles.includes('admin');
  const writer = admin || session.roles.includes('entwickler');
  const refuse = (status: number, code: string) => Promise.reject(new FilesApiError(status, code, code));
  const mayTouch = (file: FileView) => file.owner === me || admin;
  const find = (id: string) => {
    const file = files.get(id);
    return file !== undefined && mayTouch(file) ? file : undefined;
  };
  const used = () => [...files.values()].reduce((sum, f) => sum + f.size, 0);

  return {
    uploaded,
    limits: async () => MOCK_LIMITS,
    async list({ owner, cursor, limit = pageSize } = {}) {
      if (owner === undefined ? !admin : owner !== me && !admin) return refuse(403, 'forbidden');
      const all = [...files.values()]
        .filter((f) => f.status === 'ready' && (owner === undefined || f.owner === owner))
        // Newest ready first, like the server.
        .sort((a, b) => (b.readyAt ?? b.createdAt).localeCompare(a.readyAt ?? a.createdAt) || (a.id < b.id ? 1 : -1));
      const from = cursor === undefined ? 0 : Number(cursor);
      const page = all.slice(from, from + limit);
      return { files: page, next: from + limit < all.length ? String(from + limit) : null };
    },
    async start(upload) {
      if (!writer) return refuse(403, 'forbidden');
      if (used() + upload.size > QUOTA_BYTES) return refuse(413, 'quota_exceeded');
      const id = crypto.randomUUID();
      const file: FileView = { id, owner: me, name: upload.name, size: upload.size, type: upload.type, status: 'pending', createdAt: new Date().toISOString(), readyAt: null };
      files.set(id, file);
      const key = `tenants/${session.organisation.id}/owners/${me}/${id}`;
      keys.set(key, id);
      return { file, key };
    },
    async sign(request) {
      const id = keys.get(request.key);
      if (id === undefined || find(id) === undefined) return refuse(404, 'not_found');
      return { url: `https://objects.example.test/${request.key}`, key: request.key, headers: {}, expiresAt: new Date(Date.now() + 300_000).toISOString() };
    },
    async complete(fileId) {
      const file = find(fileId);
      if (file === undefined) return refuse(404, 'not_found');
      if (!uploaded.has(fileId)) return refuse(409, 'conflict');
      const ready: FileView = { ...file, status: 'ready', readyAt: new Date().toISOString() };
      files.set(fileId, ready);
      return ready;
    },
    async cancel(fileId) {
      if (find(fileId)?.status === 'pending') files.delete(fileId);
    },
    async download(fileId) {
      const file = find(fileId);
      if (file === undefined || file.status !== 'ready') return refuse(404, 'not_found');
      return { url: `https://objects.example.test/download/${fileId}`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
    async remove(fileId) {
      const file = find(fileId);
      if (file === undefined) return refuse(404, 'not_found');
      if (!writer) return refuse(403, 'forbidden');
      files.delete(fileId);
    },
    async erase(fileId) {
      return this.remove(fileId);
    },
  };
}

/** Pretends to send the bytes: progress in a few steps, then the file counts as uploaded. */
function simulatedEngine(api: { readonly uploaded: Set<string> }, keyToFile: (key: string) => string | undefined, stepMs: number): TransferEngine {
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  return {
    send(id, file, key, on) {
      let step = 0;
      const steps = 4;
      timers.set(
        id,
        setInterval(() => {
          step++;
          on.progress((file.size * step) / steps, file.size);
          if (step < steps) return;
          clearInterval(timers.get(id));
          timers.delete(id);
          const fileId = keyToFile(key);
          if (fileId !== undefined) api.uploaded.add(fileId);
          on.done();
        }, stepMs),
      );
    },
    retry() {},
    cancel(id) {
      clearInterval(timers.get(id));
      timers.delete(id);
    },
    destroy() {
      for (const timer of timers.values()) clearInterval(timer);
      timers.clear();
    },
  };
}

/** The mock's uploader: the real queue on a simulated transfer. */
export function mockUploader(api: { readonly uploaded: Set<string> }, stepMs = 120): UploaderFactory {
  return (options) => createUploadQueue({ ...options, engine: simulatedEngine(api, (key) => key.split('/').pop(), stepMs) });
}
