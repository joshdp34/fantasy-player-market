import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { RecentGame } from '../api/participant';

const TIP_WIDTH = 220;
const day = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: 'numeric',
});

/**
 * A player's name that shows, on hover or keyboard focus, the fantasy points
 * from each game behind the current price, newest first. Like ColumnHeading,
 * the popup is fixed to the viewport so a scrolling table cannot clip it.
 */
export function RecentPoints({
  games,
  children,
}: {
  games: readonly RecentGame[] | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const show = () => {
    const box = anchor.current?.getBoundingClientRect();
    if (!box) return;
    setPosition({
      left: Math.max(8, Math.min(box.left, window.innerWidth - TIP_WIDTH - 8)),
      top: box.bottom + 6,
    });
  };
  const hide = () => setPosition(null);
  useEffect(() => {
    if (!position) return;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [position]);
  if (!games) return <>{children}</>;
  return (
    <span
      ref={anchor}
      className="recent-points"
      aria-describedby={id}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === 'Escape') hide();
      }}
    >
      {children}
      <span
        role="tooltip"
        id={id}
        className="column-tip recent-points-tip"
        hidden={!position}
        style={
          position
            ? { left: position.left, top: position.top, width: TIP_WIDTH }
            : undefined
        }
      >
        <strong>Games behind this price</strong>
        {games.length ? (
          <ol>
            {games.map((game, index) => (
              <li key={index}>
                <span>
                  {game.kickoffAt
                    ? day.format(new Date(game.kickoffAt))
                    : 'Game'}
                </span>
                <span>{game.points.toFixed(2)} pts</span>
              </li>
            ))}
          </ol>
        ) : (
          <span>No counted games yet. The price uses the position median.</span>
        )}
      </span>
    </span>
  );
}
