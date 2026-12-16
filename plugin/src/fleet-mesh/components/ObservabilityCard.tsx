import type { FC } from 'react';
import {
  Card,
  CardBody,
  CardTitle,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Spinner,
  Tooltip
} from '@patternfly/react-core';
import type { KialiLink } from '../types/kiali';
import { kialiStandaloneLinkLabel, ossmcLinkLabel } from '../utils/observabilityLinkLabels';
import { useKialiTranslation } from 'utils/I18nUtils';
import { KialiExternalLink, OssmcConsoleLink } from './ObservabilityLinks';
import { HelpHint } from './HelpHint';

function firstStandaloneUrl(links: KialiLink[]): string | undefined {
  return links.find(link => link.standaloneUrl)?.standaloneUrl;
}

function firstOssmcUrl(links: KialiLink[]): string | undefined {
  return links.find(link => link.ossmcUrl)?.ossmcUrl;
}

/** Always-visible detail card with horizontal Kiali and OSSMC rows. */
const ObservabilityCard: FC<{ links: KialiLink[]; loaded?: boolean }> = ({ links, loaded = true }) => {
  const { t } = useKialiTranslation();
  const standaloneUrl = firstStandaloneUrl(links);
  const ossmcUrl = firstOssmcUrl(links);

  return (
    <Card isCompact>
      <CardTitle>
        <strong>{t('Observability')}</strong>
      </CardTitle>
      <CardBody>
        {!loaded ? (
          <Spinner size="md" aria-label={t('Loading observability links')} />
        ) : (
          <DescriptionList isCompact isHorizontal>
            <DescriptionListGroup>
              <DescriptionListTerm>
                <Tooltip content={t('Opens this control plane in the standalone Kiali console for its cluster.')}>
                  <span>
                    <strong>{t('Kiali')}:</strong> <HelpHint />
                  </span>
                </Tooltip>
              </DescriptionListTerm>
              <DescriptionListDescription>
                {standaloneUrl ? (
                  <KialiExternalLink href={standaloneUrl}>{kialiStandaloneLinkLabel(standaloneUrl)}</KialiExternalLink>
                ) : (
                  t('Kiali not available')
                )}
              </DescriptionListDescription>
            </DescriptionListGroup>
            <DescriptionListGroup>
              <DescriptionListTerm>
                <Tooltip content={t('Opens this control plane in the OSSMC Service Mesh perspective.')}>
                  <span>
                    <strong>{t('OSSMC')}:</strong> <HelpHint />
                  </span>
                </Tooltip>
              </DescriptionListTerm>
              <DescriptionListDescription>
                {ossmcUrl ? (
                  <OssmcConsoleLink url={ossmcUrl}>{ossmcLinkLabel(ossmcUrl, t('Console'))}</OssmcConsoleLink>
                ) : (
                  t('OSSMC not available')
                )}
              </DescriptionListDescription>
            </DescriptionListGroup>
          </DescriptionList>
        )}
      </CardBody>
    </Card>
  );
};

export default ObservabilityCard;
