import Runtime from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRuntime.js";

let order;
let runtime;
let stepTimer;
let previousStatistics;
let observedCameraId = 0;
let reportedCameraId;
let closed = false;

function post(message, transfer = []) {
  self.postMessage(message, transfer);
}

function dispose() {
  closed = true;
  clearTimeout(stepTimer);
  runtime?.destroy();
  order?.terminate();
  self.close();
}

function fail(error) {
  if (!closed) {
    post({ type: "error", message: error.message });
    dispose();
  }
}

function reportStatistics() {
  const statistics = runtime.statistics;
  if (
    observedCameraId !== reportedCameraId ||
    Object.keys(statistics).some(
      (key) => statistics[key] !== previousStatistics[key],
    )
  ) {
    previousStatistics = statistics;
    reportedCameraId = observedCameraId;
    post({ type: "statistics", cameraId: observedCameraId, statistics });
  }
}

function schedule() {
  if (stepTimer !== undefined || closed) {
    return;
  }
  stepTimer = setTimeout(() => {
    stepTimer = undefined;
    try {
      runtime.step();
      reportStatistics();
    } catch (error) {
      fail(error);
    }
  }, 0);
}

function initializeOrder({ orderUrl, ...init }) {
  order = new Worker(orderUrl, { type: "module" });
  order.onerror = (event) => fail(new Error(event.message));
  order.onmessageerror = () =>
    fail(new Error("Unreadable paged order message"));
  order.onmessage = ({ data }) => {
    if (closed) {
      return;
    }
    try {
      if (data.type === "error") {
        throw new Error(data.message);
      }
      if (runtime) {
        runtime.reply(data);
        schedule();
      } else {
        post(data, data.ids ? [data.ids.buffer] : []);
      }
    } catch (error) {
      fail(error);
    }
  };
  order.postMessage(init);
}

self.onmessageerror = () => fail(new Error("Unreadable paged render message"));
self.onmessage = ({ data: message }) => {
  if (closed) {
    return;
  }
  try {
    switch (message.type) {
      case "dispose":
        dispose();
        return;
      case "init":
        initializeOrder(message);
        return;
      case "sort":
        order.postMessage(
          message,
          message.centers ? [message.centers.buffer] : [],
        );
        return;
      case "ack":
        order.postMessage(message, [message.buffer]);
        return;
      case "attach":
        runtime = new Runtime(
          message.asset,
          message,
          order,
          schedule,
          post,
          fail,
        );
        break;
      case "camera":
        runtime.observe(message.camera, message.ended, message.geometry);
        observedCameraId = message.id;
        post({ type: "cameraSeen", id: message.id });
        break;
      case "visibility":
        runtime.setVisible(message.visible);
        break;
      case "cacheBudget":
        runtime.setCacheLimit(message.maximumCacheBytes);
        reportStatistics();
        return;
      case "uploaded":
        runtime.uploaded(message.id);
        break;
      case "decision":
        runtime.decide(
          message.id,
          message.accept,
          message.buffer,
          message.deferHandoff,
        );
        break;
      default:
        throw new Error("Unexpected paged render message");
    }
    schedule();
  } catch (error) {
    fail(error);
  }
};
post({ type: "coordinatorReady" });
