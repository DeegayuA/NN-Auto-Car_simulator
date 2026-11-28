/**
 * main.js — Entry point: wire the canvases, the engine and the control panel.
 */
(() => {
   const byId = (id) => document.getElementById(id);
   const engine = new AppEngine({
      map: byId("map-canvas"),
      minimap: byId("minimap-canvas"),
      network: byId("network-canvas"),
   });
   engine.panel = new ControlPanel(engine, { root: byId("app") });
   engine.init();
   window.engine = engine; // handy from the browser console
})();
