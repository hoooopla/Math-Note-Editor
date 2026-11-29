// Deterministic, synthetic notes shared by browser benchmarks and the preview seeder.
export function performanceFixture(scale = 1) {
  const size = Math.min(4, Math.max(1, Number(scale) || 1));
  const prefix = 'test:performance';
  const leaf = `${prefix}/lemma`;
  const proof = `${prefix}/proof`;
  const diagram = `${prefix}/diagram`;
  const root = `${prefix}/long-note`;
  const unique = `${prefix}/unique-note`;
  const closed = `${prefix}/closed-note`;
  const plain = `${prefix}/plain-note`;
  const math = `${prefix}/math-note`;
  const rows = Array.from({ length: 240 * size }, (_, i) => {
    if (i % 48 === 0) return `## Section ${i / 48 + 1}\nA linked statement [[${leaf}]] and a [source link](https://example.com).`;
    if (i % 17 === 0) return String.raw`Step ${i}: $\frac{x_${i}+y_${i}}{1+z_${i}^2}\leq\sum_{k=1}^{n}a_k$.`;
    if (i % 39 === 0) return String.raw`\[
\begin{align*}a_i &= b_i+c_i\\ d_i &= \int_0^1 f_i(x)\,dx\end{align*}
\]`;
    if (i % 61 === 0) return `Expanded reference: [[${proof}∨]]`;
    return `Line ${i}: We refine the estimate while keeping definitions and references in view.`;
  });
  const mixedContent = `# Long mixed note\nOpening estimate $\\tooltip{\\leq}{By the performance lemma, $x^2+y^2\\leq z^2$.}$.\n${rows.join('\n')}\n[[${proof}∨]]\nEnd of performance fixture.`;
  const proofContent = `### Proof with nested references\n${Array.from({ length: 55 * size }, (_, i) => `Proof step ${i}: $a_${i}+b_${i}=c_${i}$.`).join('\n')}\n[[${leaf}∨]]\n[[${diagram}∨]]\nEnd of nested proof.`;
  let occurrence = 0;
  const uniqueContent = mixedContent.replaceAll(`[[${proof}∨]]`, () =>
    `[[${prefix}/proof-${String(++occurrence).padStart(2, '0')}∨]]`);
  const uniqueProofs = Array.from({ length: occurrence }, (_, index) => ({
    title: `Performance unique proof ${index + 1}`,
    label: `${prefix}/proof-${String(index + 1).padStart(2, '0')}`,
    // Keep the formula count and length identical while varying each proof's math.
    content: proofContent.replace(/\$a_/g, `$${'defghijklmnopqrs'[index]}_`)
  }));
  return [
    { title: 'Performance lemma', label: leaf, content: String.raw`A useful bound is $\|x+y\|\leq\|x\|+\|y\|$.
\[
\sum_{k=1}^{n}a_k\leq C
\]` },
    { title: 'Performance diagram', label: diagram, content: String.raw`\[
\begin{tikzcd} A \arrow[r,"f"] \arrow[d,"g"] & B \arrow[d,"h"] \\ C \arrow[r,"k"] & D \end{tikzcd}
\]` },
    { title: 'Performance proof', label: proof, content: proofContent },
    ...uniqueProofs,
    { title: 'Performance long note', label: root, content: mixedContent },
    { title: 'Performance unique embeds', label: unique, content: uniqueContent },
    { title: 'Performance closed embeds', label: closed, content: mixedContent.replaceAll(`[[${proof}∨]]`, `[[${proof}]]`) },
    { title: 'Performance plain note', label: plain, content: Array.from({ length: 1600 * size }, (_, i) => `Line ${i}: A long prose note for editing and save measurements.`).join('\n') },
    { title: 'Performance math note', label: math, content: Array.from({ length: 240 * size }, (_, i) => String.raw`Step ${i}: $\frac{x_${i}+y_${i}}{1+z_${i}^2}\leq\sum_{k=1}^{n}a_k$.`).join('\n') }
  ];
}
