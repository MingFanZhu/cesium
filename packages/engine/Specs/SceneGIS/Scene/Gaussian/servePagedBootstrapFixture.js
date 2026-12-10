import { buildModuleUrl } from "../../../../index.js";

/** Run the built bootstrap worker with test-owned asset responses. */
export default function servePagedBootstrapFixture(
  entry,
  spec,
  directory,
  blocks,
  files,
) {
  // Supply only the asset responses from inside the dedicated worker. The
  // byte parser and gzip decoder come from the real built module.
  const script = `
    const { entry, spec, directory, blocks } = ${JSON.stringify({
      entry: new URL(entry, document.baseURI).href,
      spec,
      directory: Array.from(directory),
      blocks: Array.from(blocks),
    })};
    self.fetch = async (url, { headers }) => {
    const supplied = new Headers(headers);
    if (supplied.get("X-Paged-Test") !== "bootstrap") {
      throw new Error("Missing fixture header");
    }
    if (url === entry) {
      return Response.json(spec);
    }
    const bytes = url === new URL("addresses.bin", entry).href ? directory
      : url === new URL("blocks.bin", entry).href ? blocks : undefined;
    const range = bytes && "bytes=0-" + (bytes.length - 1);
    if (!bytes || supplied.get("Range") !== range) {
      throw new Error("Unexpected resource address or range " + url);
    }
    return new Response(Uint8Array.from(bytes), {
      status: 206,
      headers: { "Content-Range": "bytes 0-" + (bytes.length - 1) + "/" + bytes.length },
    });
    };
    self.onmessage = async (event) => {
    await import(${JSON.stringify(buildModuleUrl("Workers/SceneGISGaussianPagedBootstrapWorker.js"))});
    self.onmessage(event);
    };`;
  const urls = [];
  function moduleUrl(source) {
    const url = URL.createObjectURL(
      new Blob([source], { type: "text/javascript" }),
    );
    urls.push(url);
    return url;
  }
  const url = moduleUrl(script);
  const NativeWorker = window.Worker;
  const bootstrap = buildModuleUrl(
    "Workers/SceneGISGaussianPagedBootstrapWorker.js",
  );
  const coordinator = buildModuleUrl(
    "Workers/SceneGISGaussianPagedCoordinatorWorker.js",
  );
  let broker;
  if (files) {
    const children = {};
    for (const name of ["Selection", "Data"]) {
      const child = buildModuleUrl(
        `Workers/SceneGISGaussianPaged${name}Worker.js`,
      );
      children[child] = moduleUrl(`
        const fetchOther = self.fetch.bind(self);
        const files = new Map(${JSON.stringify(
          Object.entries(files).map(([path, data]) => [
            new URL(path, new URL(entry, document.baseURI)).href,
            Array.from(data),
          ]),
        )});
        self.fetch = async (address, request) => {
          const bytes = files.get(address);
          if (!bytes) return fetchOther(address, request);
          const headers = new Headers(request.headers);
          const match = /^bytes=(\\d+)-(\\d+)$/.exec(headers.get("Range"));
          if (!match || headers.get("X-Paged-Test") !== "bootstrap") {
            throw Error("Unexpected child range " + address);
          }
          const start = Number(match[1]), end = Number(match[2]);
          return new Response(Uint8Array.from(bytes.slice(start, end + 1)), {
            status: 206,
            headers: { "Content-Range": "bytes " + start + "-" + end + "/" + bytes.length },
          });
        };
        const messages = [];
        self.onmessage = (event) => messages.push(event);
        await import(${JSON.stringify(child)});
        for (const event of messages) {
          self.onmessage(event);
        }
      `);
    }
    broker = moduleUrl(`
      const NativeWorker = self.Worker;
      const paths = ${JSON.stringify(children)};
      self.Worker = function (entry, options) {
        return new NativeWorker(paths[entry] ?? entry, options);
      };
      await import(${JSON.stringify(coordinator)});
    `);
  }
  spyOn(window, "Worker").and.callFake(function (entry, options) {
    const target =
      entry === bootstrap
        ? url
        : broker && entry === coordinator
          ? broker
          : entry;
    return new NativeWorker(target, options);
  });
  return () => {
    for (const url of urls) {
      URL.revokeObjectURL(url);
    }
  };
}
