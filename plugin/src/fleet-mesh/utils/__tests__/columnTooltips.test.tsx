import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { headerWithTooltip } from '../columnTooltips';
import { buildControlPlaneTableColumns } from '../controlPlaneColumnDefs';

describe('headerWithTooltip', () => {
  it('renders the column label inside the tooltip trigger', () => {
    const { title } = headerWithTooltip('Name', 'The name of the control plane.');
    render(<>{title as ReactNode}</>);
    expect(screen.getByText('Name')).toBeInTheDocument();
  });

  it('keeps the plain label available as the data-label prop', () => {
    const { props } = headerWithTooltip('Name', 'The name of the control plane.');
    expect(props['data-label']).toBe('Name');
  });
});

describe('buildControlPlaneTableColumns', () => {
  const t = (key: string): string => key;
  const labels = ['Name', 'Type', 'Mesh ID', 'Cluster', 'Namespace', 'Version', 'Observe', 'Created', 'Status'];

  it('gives every column a tooltip header with a plain data-label', () => {
    const columns = buildControlPlaneTableColumns(t);
    expect(columns).toHaveLength(labels.length);
    expect(columns.map(column => column.props['data-label'])).toEqual(labels);
    render(
      <>
        {columns.map(column => (
          <div key={column.id}>{column.title as ReactNode}</div>
        ))}
      </>
    );
    for (const label of labels) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});
