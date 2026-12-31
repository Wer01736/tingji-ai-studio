export function art() {
  const { sin, cos, exp, PI } = Math
  let s =
    '<svg viewBox="0 0 960 260" preserveAspectRatio="none"><defs><linearGradient id="t"><stop stop-color="#6a6eff" stop-opacity="0"/><stop offset=".18" stop-color="#7b88ff"/><stop offset=".43" stop-color="#b59aff"/><stop offset=".62" stop-color="#f4b8ff"/><stop offset=".8" stop-color="#9979ff"/><stop offset="1" stop-color="#7662ff" stop-opacity="0"/></linearGradient><linearGradient id="u"><stop stop-color="#7861ff" stop-opacity="0"/><stop offset=".35" stop-color="#7f56ff"/><stop offset=".62" stop-color="#b49bff"/><stop offset="1" stop-color="#7b50ff" stop-opacity="0"/></linearGradient></defs>'
  for (let i = 0; i < 165; i++) {
    let x = i * 5.8,
      h =
        1 +
        Math.pow(sin((PI * x) / 960), 3) *
          Math.abs(sin(i * 6.74) * sin(i * 1.63)) *
          100
    s +=
      '<path stroke="#aaa3ff" opacity=".17" stroke-width="1.6" d="M' +
      x +
      ' ' +
      (130 - h) +
      'v' +
      h * 2 +
      '"/>'
  }
  for (let j = 0; j < 2; j++)
    for (let k = 0; k < 25; k++) {
      let d = '',
        a = k / 24
      for (let i = 0; i <= 160; i++) {
        let x = i * 6,
          t = (x - 480) / 480,
          y =
            130 +
            exp(-4.7 * t * t) *
              ((j ? 65 : 100) *
                sin(10 * t + (j ? -0.8 : 1.5) + a * 1.65) *
                (j ? 0.65 + a * 0.25 : 1 - a * 0.25) +
                34 * sin(16 * t + 1.8 - a * 2.7) * (1 - a) +
                24 * cos(5 * t + 3.3 * a) * (j ? -1 : 1)) +
            sin(10 * t + 6 * a) * 6
        d += (i ? 'L' : 'M') + x + ' ' + y.toFixed(1)
      }
      s +=
        '<path d="' +
        d +
        '" fill="none" stroke="url(#' +
        (j ? 't' : 'u') +
        ')" stroke-width="' +
        (k % 8 === 0 ? 1.5 : 1) +
        '" opacity="' +
        (0.28 + 0.58 * Math.pow(Math.sin(a * 3.14 + 1.57), 4)) +
        '"/>'
    }
  return s + '</svg>'
}
