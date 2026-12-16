import type { FC } from 'react';
import { HelpIcon } from '@patternfly/react-icons';

/**
 * Question-mark icon rendered beside a label to mark its hover tooltip.
 * It sits inside the tooltip trigger, so hovering the icon or the label
 * both show the tooltip.
 */
export const HelpHint: FC = () => (
  <span style={{ marginLeft: '0.25rem' }}>
    <HelpIcon />
  </span>
);
