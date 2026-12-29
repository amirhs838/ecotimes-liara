// Only the active workers fetch source files. Waiting jobs hold a key and a
// callback, never a stream or an image buffer. Identical requests share work.
type Job = { start: () => void; urgent: boolean };

export function createImageJobs(workers: number, queueLimit: number, waitMs: number) {
  const jobs = new Map<string, Promise<Buffer | null>>();
  const waiting: Job[] = [];
  let running = 0;

  return function schedule(id: string, encode: () => Promise<Buffer | null>, urgent = false) {
    const existing = jobs.get(id);
    if (existing) return existing;
    if (running >= workers && waiting.length >= queueLimit) return Promise.resolve(null);

    const job = new Promise<Buffer | null>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const entry = {
        urgent,
        start() {
          clearTimeout(timer);
          running++;
          Promise.resolve().then(encode).catch(() => null).then((bytes) => {
            running--;
            jobs.delete(id);
            resolve(bytes);
            waiting.shift()?.start();
          });
        },
      };

      if (running < workers) {
        entry.start();
        return;
      }
      const firstNormal = urgent ? waiting.findIndex((item) => !item.urgent) : -1;
      if (firstNormal !== -1) waiting.splice(firstNormal, 0, entry);
      else waiting.push(entry);
      timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(entry), 1);
        jobs.delete(id);
        resolve(null);
      }, waitMs);
    });
    jobs.set(id, job);
    return job;
  };
}
