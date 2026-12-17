import ObserverScheduler from "./Observer/_SceneGISObserverScheduler.js";

/** Scene integration at the existing observer dispatch points. @private */
const ObserverPasses = {
  prepare: ObserverScheduler.prepare,
  execute: ObserverScheduler.execute,
};
export default ObserverPasses;
