import { memo } from 'react';

// Batch all 180 engraved divisions into three strokes. The fourth stroke follows
// the actual chord between the two photographs, even at the ends of the scale.
function graduations() {
  const paths = ['', '', ''];
  for (let i = 0; i < 180; i++) {
    const angle = (i * Math.PI) / 90;
    const level = i % 15 === 0 ? 2 : i % 5 === 0 ? 1 : 0;
    const pt = (r: number) => (Math.sin(angle) * r).toFixed(2) + ',' + (Math.cos(angle) * r).toFixed(2);
    paths[level] += 'M' + pt(513) + 'L' + pt([519, 525, 535][level]!);
  }
  return paths;
}
const ticks = graduations();
export const indexAngle = (percent: number) => Math.asin(percent / 50 - 1) + 'rad';

export const OpticalRim = memo(function OpticalRim() {
  return (
    <svg className="optical-rim" viewBox="-500 -500 1000 1000" aria-hidden="true">
      <circle r="507" fill="none" stroke="currentColor" opacity=".35" />
      {ticks.map((d, i) => (
        <path d={d} key={i} stroke="currentColor" strokeWidth={i === 2 ? 2 : 1.35} opacity={0.45 + 0.26 * i} />
      ))}
      <path className="rim-pointer" fill="currentColor" d="M-8 -536H8L0 -512Z" />
    </svg>
  );
});
