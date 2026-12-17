export function poly(c, points, color, stroke, line = 1) {
  c.beginPath();
  points.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
  c.closePath();
  if (color) { c.fillStyle = color; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = line; c.stroke(); }
}
export function oval(c, x, y, rx, ry, color) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
}
export function line(c, points, color, width = 1) {
  c.beginPath();
  points.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.stroke();
}
export function rect(c, x, y, w, h, color, radius = 0) {
  c.beginPath();
  c.roundRect(x, y, w, h, radius);
  c.fillStyle = color;
  c.fill();
}
export function seeded(i) {
  const n = Math.sin(i * 132.4 + 19.2) * 43758.5453;
  return n - Math.floor(n);
}
export function backdrop(c, w, h, from, to) {
  const gradient = c.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, from);
  gradient.addColorStop(1, to);
  c.fillStyle = gradient;
  c.fillRect(0, 0, w, h);
}
export function sparks(c, x, y, age, color, power = 1) {
  if (age < 0 || age > 1050) return;
  c.save();
  const u = age / 1050;
  const spread = 10 + 100 * (1 - (1 - u) ** 3);
  c.globalAlpha = 1 - u;
  for (let i = 0; i < 17; i++) {
    const a = i / 17 * Math.PI * 2;
    const d = spread * (.5 + seeded(i) * .6) * power;
    const px = x + Math.cos(a) * d;
    const py = y + Math.sin(a) * d * .53 - 20 * u;
    line(c, [[px, py], [px + Math.cos(a) * 10, py + Math.sin(a) * 10]], color, 3.5 - 2 * u);
  }
  c.restore();
}
