// VineReader 前端入口（P0 占位）。
// 后续按方案接入：书库扫描、封面墙、阅读器内核（foliate-js / PDF.js）、批注本地存储。
// 说明：前端是否引入 TypeScript + 框架，在 P0 原型阶段结合开发体验再定；
// 当前骨架保持零打包器、最轻量。

document.addEventListener("DOMContentLoaded", () => {
  const grid = document.getElementById("shelf-grid");
  if (grid) {
    grid.setAttribute("aria-busy", "false");
  }
});
