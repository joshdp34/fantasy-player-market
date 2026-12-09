import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type { SortDirection } from '../table-sort';

const TIP_WIDTH = 280;

/**
 * A column heading whose description appears on hover, keyboard focus or tap.
 * With `sort`, the label is a button that sorts the table by this column.
 * The tooltip is fixed to the viewport so a scrolling table cannot clip it,
 * and it stays in the page for screen readers through aria-describedby.
 */
export function ColumnHeading({
  label,
  description,
  sort,
}: {
  label: string;
  description: string;
  sort?: { direction: SortDirection | null; onSort: () => void };
}) {
  const id = useId();
  const anchor = useRef<HTMLElement>(null);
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
  const help = {
    'aria-describedby': id,
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    },
  };
  return (
    <th scope="col" aria-sort={sort ? (sort.direction ?? 'none') : undefined}>
      {sort ? (
        <button
          ref={anchor as RefObject<HTMLButtonElement>}
          type="button"
          className="column-sort"
          onClick={sort.onSort}
          {...help}
        >
          <span className="column-help">{label}</span>
          <span className="sort-mark" aria-hidden="true">
            {sort.direction === 'ascending'
              ? '▲'
              : sort.direction === 'descending'
                ? '▼'
                : '↕'}
          </span>
        </button>
      ) : (
        <span
          ref={anchor as RefObject<HTMLSpanElement>}
          className="column-help"
          tabIndex={0}
          {...help}
        >
          {label}
        </span>
      )}
      <span
        role="tooltip"
        id={id}
        className="column-tip"
        hidden={!position}
        style={
          position
            ? { left: position.left, top: position.top, width: TIP_WIDTH }
            : undefined
        }
      >
        {description}
      </span>
    </th>
  );
}
