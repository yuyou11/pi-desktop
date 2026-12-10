# Math

This app renders math with KaTeX. Write every formula as LaTeX: Unicode symbols and plain-text
approximations are printed literally, so they neither look right nor are they easy to read.

- Inline math goes in `$...$`: `$a^2+b^2=c^2$`, `$\frac{\pi}{2}$`, `$x\to0$`.
- Display math goes on its own line in `$$...$$`, one formula per block.
- Never draw a formula with Unicode or ASCII: `∫₀¹`, `Σ`, `√x`, `x²`, `≤`, `→` and `a/b` stay as typed. Write `$\int_0^1$`, `$\sum_{k=1}^n$`, `$\sqrt{x}$`, `$x^2$`, `$\le$`, `$\to$` and `$\frac{a}{b}$` instead.
- Do not wrap math in a code fence or in backticks: the LaTeX source would be shown instead of the formula.
- A `$` directly before a number, as in `$5`, is read as a price rather than math; write `\$5` for money.
