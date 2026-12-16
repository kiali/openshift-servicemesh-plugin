import type { ReactNode } from 'react';
import { Tooltip } from '@patternfly/react-core';
import { HelpHint } from '../components/HelpHint';

/**
 * Column header fields with a hover tooltip on the column name.
 *
 * The console's TableHeader renders column.title directly as the header
 * cell's children, so the tooltip has to be part of the title element
 * itself: PatternFly's Th tooltip prop only appears on truncation for
 * sortable columns, and Th's info prop renders a separate icon instead of
 * a popup over the name. The SDK types title as a string even though the
 * console renders any ReactNode it is given, hence the cast. The plain
 * label is re-supplied through props so the console's data-label={title}
 * keeps a readable value instead of the element's stringification.
 */
export function headerWithTooltip(
  title: string,
  tooltip: ReactNode
): { props: { 'data-label': string }; title: string } {
  return {
    title: (
      <Tooltip content={tooltip}>
        <span>
          {title} <HelpHint />
        </span>
      </Tooltip>
    ) as unknown as string,
    props: { 'data-label': title }
  };
}
