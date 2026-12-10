import BoundingSphere from "../../../../../Core/BoundingSphere.js";
import buildModuleUrl from "../../../../../Core/buildModuleUrl.js";
import Cartesian3 from "../../../../../Core/Cartesian3.js";
import Matrix4 from "../../../../../Core/Matrix4.js";
import Resource from "../../../../../Core/Resource.js";
import RuntimeError from "../../../../../Core/RuntimeError.js";

function restoreError({ name, message }) {
  switch (name) {
    case "RuntimeError":
      return new RuntimeError(message);
    case "TypeError":
      return new TypeError(message);
    case "SyntaxError":
      return new SyntaxError(message);
    case "RangeError":
      return new RangeError(message);
    default: {
      const error = new Error(message);
      error.name = name;
      return error;
    }
  }
}

/**
 * Prepare the root asset outside the rendering thread.
 * @private
 */
export default async function _SceneGISGaussianPagedBootstrap(
  url,
  budget,
  signal,
) {
  signal.throwIfAborted();
  const entry = Resource.createIfNeeded(url);
  const base = document.baseURI;
  const describe = (resource) => ({
    url: new URL(resource.url, base).href,
    headers: { ...resource.headers },
  });
  const derive = (url) => describe(entry.getDerivedResource({ url }));
  const resources = {
    entry: describe(entry),
    directory: derive("addresses.bin"),
    blocks: derive("blocks.bin"),
  };

  return new Promise((resolve, reject) => {
    const worker = new Worker(
      buildModuleUrl("Workers/SceneGISGaussianPagedBootstrapWorker.js"),
      { type: "module" },
    );

    function dispose() {
      signal.removeEventListener("abort", abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }

    function abort() {
      dispose();
      reject(signal.reason);
    }

    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = (event) => {
      dispose();
      reject(
        new RuntimeError(
          event.message || "Paged bootstrap worker failed to load",
        ),
      );
    };
    worker.onmessageerror = () => {
      dispose();
      reject(new RuntimeError("Unreadable paged bootstrap asset"));
    };
    worker.onmessage = ({ data }) => {
      if (signal.aborted) {
        return;
      }
      dispose();
      if (data.error) {
        reject(restoreError(data.error));
        return;
      }
      try {
        const { lo, hi, ...asset } = data.asset;
        asset.bounds = BoundingSphere.fromCornerPoints(
          Cartesian3.fromArray(lo),
          Cartesian3.fromArray(hi),
        );
        if (asset.spec.localToFixed !== undefined) {
          asset.localToFixed = Matrix4.fromArray(asset.spec.localToFixed);
        }
        asset.payload = derive(asset.spec.payload);
        asset.residual = derive(asset.spec.residualRows);
        resolve(asset);
      } catch (error) {
        reject(error);
      }
    };
    try {
      worker.postMessage({ resources, budget });
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}
