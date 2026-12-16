// Why CPU-heavy synchronous code hurts a Node server, and two fixes.
// Run: npm run demo:event-loop  — then, in another terminal:
//
//   curl localhost:4100/block &  sleep 0.2; curl -w '%{time_total}s\n' localhost:4100/ping
//     → ping waits until the computation is done (over a second)
//   curl localhost:4100/worker & sleep 0.2; curl -w '%{time_total}s\n' localhost:4100/ping
//     → ping answers in a few milliseconds
//   curl localhost:4100/chunked & sleep 0.2; curl -w '%{time_total}s\n' localhost:4100/ping
//     → ping answers quickly too
//
// Node runs your JavaScript on ONE thread (the event loop). I/O (network,
// files, crypto.scrypt, DNS) is handed to the OS or libuv's thread pool, so
// it never blocks. But a long synchronous loop holds the thread: no other
// request, timer or callback can run until it finishes.
import { createServer } from "node:http";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { monitorEventLoopDelay } from "node:perf_hooks";

/** Deliberately slow CPU work (1–3 s for 42 on a laptop). */
function fibonacci(n: number): number {
  return n < 2 ? n : fibonacci(n - 1) + fibonacci(n - 2);
}

if (!isMainThread) {
  // Runs inside the worker: its own V8 isolate and event loop, on another thread
  parentPort!.postMessage(fibonacci(workerData as number));
} else {
  const N = 42;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();

  const inWorker = (n: number) =>
    new Promise<number>((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: n,
        execArgv: process.execArgv, // keep tsx's TypeScript loader
      });
      worker.once("message", resolve).once("error", reject);
    });

  /** Same total work, but yields to the event loop between slices. */
  async function sumInChunks(total: number): Promise<number> {
    let sum = 0;
    for (let start = 0; start < total; start += 5_000_000) {
      for (let i = start; i < Math.min(start + 5_000_000, total); i++)
        sum += i % 7;
      await new Promise((resolve) => setImmediate(resolve)); // let others run
    }
    return sum;
  }

  const server = createServer(async (req, res) => {
    const started = performance.now();
    let result: unknown = "pong";
    if (req.url === "/block") result = fibonacci(N); // blocks EVERYONE
    if (req.url === "/worker") result = await inWorker(N); // blocks no one
    if (req.url === "/chunked") result = await sumInChunks(1_000_000_000);
    const ms = Math.round(performance.now() - started);
    res.end(
      `${req.url}: ${result} in ${ms} ms (max event-loop delay so far: ${Math.round(delay.max / 1e6)} ms)\n`,
    );
  });
  server.listen(4100, () =>
    console.log(
      "Demo on http://localhost:4100 (see comments for curl commands)",
    ),
  );
}
