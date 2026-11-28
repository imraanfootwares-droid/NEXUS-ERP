/**
 * A long PDF takes the processor for many seconds. In the Windows app it is built on a
 * second thread (see worker-entry.ts), so billing carries on meanwhile. Elsewhere, or
 * for a small document, it is built right here.
 */
export function inBackground<T>(
  kind: string,
  render: (data: T) => Promise<Buffer>,
  isLong: (data: T) => boolean = () => true
): (data: T) => Promise<Buffer> {
  return (data) => {
    const script = process.env.NEXUS_PDF_WORKER;
    if (!script || !isLong(data)) return render(data);
    // Asked for only here, so the web app's build never contains it.
    const { isMainThread, Worker } = process.getBuiltinModule("worker_threads");
    if (!isMainThread) return render(data);
    return new Promise<Buffer>((resolve, reject) => {
      const worker = new Worker(script, {
        workerData: { kind, data },
        resourceLimits: { maxOldGenerationSizeMb: 4096 },
      });
      worker.once("message", (reply: { pdf?: Uint8Array; error?: string }) => {
        if (reply.pdf) resolve(Buffer.from(reply.pdf));
        else reject(new Error(reply.error || "The PDF could not be made."));
        void worker.terminate();
      });
      worker.once("error", reject);
      worker.once("exit", (code) => {
        if (code !== 0) reject(new Error("The PDF could not be made. Try a smaller date range."));
      });
    });
  };
}
