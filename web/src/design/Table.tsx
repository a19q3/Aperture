import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';

export interface TableColumn<T> {
  key: string;
  /** Omit for a table with no header row. */
  label?: string;
  /** CSS grid track, e.g. `120px` or `minmax(0, 2fr)`. Defaults to an even share. */
  width?: string;
  align?: 'start' | 'center' | 'end';
  /** Set numerals and other data in IBM Plex Mono. */
  mono?: boolean;
  /** Extra class on the cell, so a page can lay its columns out on small screens. */
  className?: string;
  render: (row: T) => ReactNode;
}

export interface TableProps<T> {
  columns: TableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Makes the row a link: a stretched link in the first cell covers the row. */
  rowHref?: (row: T) => string;
  /** Accessible name for the row's link. */
  rowLabel?: (row: T) => string;
  linkColumn?: string;
  /** Stable hook for automated drivers, applied to the row element. */
  rowTestId?: (row: T) => string;
  /** Called when the pointer enters a row, or its link takes focus. */
  onRowEnter?: (row: T) => void;
  /** Accessible name for the table itself. */
  caption?: string;
  empty?: ReactNode;
  className?: string;
}

/**
 * An index, not a grid of cards: one row per instrument, columns aligned by a
 * CSS grid so numerals line up and the hairline rules do the structuring.
 *
 * Rows are real links (a stretched link in the first cell), so they are
 * keyboard-focusable, announced as links, and open with Enter.
 */
export function Table<T>({
  columns,
  rows,
  rowKey,
  rowHref,
  rowLabel,
  linkColumn,
  rowTestId,
  onRowEnter,
  caption,
  empty,
  className,
}: TableProps<T>) {
  const template = columns.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ');
  const hasHeader = columns.some((c) => c.label);

  return (
    <div
      className={['table', className].filter(Boolean).join(' ')}
      role="table"
      aria-label={caption}
      style={{ '--table-template': template } as CSSProperties}
    >
      {hasHeader ? (
        <div className="table__row table__row--head" role="row">
          {columns.map((column) => (
            <div className={cellClass(column)} role="columnheader" key={column.key}>
              {column.label}
            </div>
          ))}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <p className="table__empty">{empty ?? 'Nothing here yet.'}</p>
      ) : (
        rows.map((row) => (
          <div
            className={['table__row', rowHref ? 'table__row--link' : ''].filter(Boolean).join(' ')}
            role="row"
            key={rowKey(row)}
            data-testid={rowTestId?.(row)}
            onPointerEnter={onRowEnter ? () => onRowEnter(row) : undefined}
            onFocus={onRowEnter ? () => onRowEnter(row) : undefined}
          >
            {columns.map((column, index) => (
              <div className={cellClass(column)} role="cell" key={column.key}>
                {(linkColumn ? column.key === linkColumn : index === 0) && rowHref ? (
                  <Link className="table__link" to={rowHref(row)} aria-label={rowLabel?.(row)}>
                    {column.render(row)}
                  </Link>
                ) : (
                  column.render(row)
                )}
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function cellClass<T>(column: TableColumn<T>): string {
  return [
    'table__cell',
    column.align ? `table__cell--${column.align}` : '',
    column.mono ? 't-mono' : '',
    column.className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}
