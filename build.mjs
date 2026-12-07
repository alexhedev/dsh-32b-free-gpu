import { readFileSync, writeFileSync, readdirSync } from "node:fs";

const dir = new URL("./cells/", import.meta.url).pathname;
const cells = readdirSync(dir).filter(f => /^\d+\.(py|md)$/.test(f)).sort();

const nbCells = cells.map(f => {
  const src = readFileSync(dir + f, "utf8").replace(/\s+$/, "\n");
  const lines = src.split("\n").slice(0, -1).map(l => l + "\n");
  if (f.endsWith(".md")) return { cell_type: "markdown", metadata: {}, source: lines };
  return { cell_type: "code", execution_count: null, metadata: {}, outputs: [], source: lines };
});

const nb = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    colab: { provenance: [], toc_visible: true },
    kernelspec: { name: "python3", display_name: "Python 3" },
    language_info: { name: "python" },
    accelerator: "GPU",
  },
  cells: nbCells,
};

writeFileSync(new URL("./dsh_32b_free_gpu.ipynb", import.meta.url), JSON.stringify(nb, null, 1));
console.log("cells:", cells.length, "->", JSON.stringify(nb).length, "bytes");
