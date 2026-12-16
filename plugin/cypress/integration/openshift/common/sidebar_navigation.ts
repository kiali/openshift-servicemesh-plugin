import { Then, When } from '@badeball/cypress-cucumber-preprocessor';

When('user is at the dashboard page', () => {
  cy.visit({ url: `/` });
});

When('user clicks on the Service Mesh icon in the left navigation bar', () => {
  cy.get('button[class*="c-nav__link"]')
    .contains('Service Mesh')
    .click()
    .then(() => {
      cy.get('ul[class*="c-nav__list"]').should('be.visible');
    });
});

When('cypress intercept hooks for sidebar are registered', () => {
  cy.intercept(`**/api/mesh/controlplanes`).as('overviewRequest');
  cy.intercept(`**/api/namespaces`).as('namespacesRequest');
  cy.intercept(`**/api/namespaces/graph*`).as('graphNamespaces');
  cy.intercept(`**/api/mesh/graph?*`).as('meshRequest');
  cy.intercept(`**/api/clusters/apps*`).as('appsRequest');
  cy.intercept(`**/api/clusters/services*`).as('servicesRequest');
  cy.intercept(`**/api/clusters/workloads*`).as('workloadsRequest');
  cy.intercept(`**/api/istio/config?*`).as('istioConfigRequest');
  cy.intercept(`**/api/ai/troubleshooting`).as('troubleshootingRequest');
});

Then('Service Mesh buttons are displayed', () => {
  // PF6 sets visibility:hidden on collapsed nav <li> parents, so be.visible
  // fails even when the menu is open. Using exist is intentional here.
  [
    'Overview',
    'Traffic Graph',
    'Mesh',
    'Namespaces',
    'Applications',
    'Services',
    'Workloads',
    'Istio Config',
    'Troubleshooting'
  ].forEach(label => {
    cy.get('a[data-test="nav"]').contains(label).should('exist');
  });
});

When('user navigates to the OSSMC {string} page', (hrefName: string) => {
  const hrefMap: Record<string, string> = {
    Applications: 'applications',
    'Istio Config': 'istio',
    Mesh: 'mesh',
    Namespaces: 'namespaces',
    Overview: 'overview',
    Services: 'services',
    'Traffic Graph': 'graph',
    Troubleshooting: 'troubleshooting',
    Workloads: 'workloads'
  };
  const path = hrefMap[hrefName];
  if (!path) {
    throw new Error(`Unknown OSSMC page: "${hrefName}". Valid pages: ${Object.keys(hrefMap).join(', ')}`);
  }
  // Exact path match so /ossmconsole/istio does not also hit /ossmconsole/istios.
  cy.get('a[data-test="nav"]')
    .filter((_, el) => (el.getAttribute('href') ?? '').split('?')[0] === `/ossmconsole/${path}`)
    .click()
    .then(() => {
      cy.url().should('include', `/ossmconsole/${path}`);
    });
});

When('troubleshooting scan returns a problem', () => {
  cy.intercept('POST', '**/api/ai/troubleshooting', {
    statusCode: 200,
    body: [
      {
        category: 'data_plane',
        cluster: 'east',
        id: 'dp-east-bookinfo-service-ratings',
        impact: 'Ratings service is degraded',
        namespace: 'bookinfo',
        problem: 'health is DEGRADED',
        resource: { kind: 'Service', name: 'ratings', namespace: 'bookinfo', type: 'service' },
        ruleId: 'dp-resource-unhealthy',
        severity: 'warning',
        suggestedPrompt: 'Why is ratings degraded?',
        target: 'Service: bookinfo/ratings',
        title: 'Service "ratings" is DEGRADED'
      }
    ]
  }).as('troubleshootingRequest');
  cy.getBySel('refresh-button').click({ force: true });
  cy.wait('@troubleshootingRequest');
});

Then('user sees the overview cards', () => {
  cy.url().should('include', '/ossmconsole/overview');
  cy.wait('@overviewRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.getBySel('clusters-card').should('be.visible');
    cy.getBySel('control-planes-card').should('be.visible');
    cy.getBySel('data-planes-card').should('be.visible');
  });
});

Then('user sees the namespaces list', () => {
  cy.url().should('include', '/ossmconsole/namespaces');
  cy.wait('@namespacesRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.get('table').should('be.visible');
    cy.get('table tbody tr').should('have.length.greaterThan', 0);
  });
});

Then('user sees the applications list', () => {
  cy.url().should('include', '/ossmconsole/applications');
  cy.wait('@appsRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.get('table').should('be.visible');
    cy.get('table tbody tr').should('have.length.greaterThan', 0);
  });
});

Then('user sees the services list', () => {
  cy.url().should('include', '/ossmconsole/services');
  cy.wait('@servicesRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.get('table').should('be.visible');
    cy.get('table tbody tr').should('have.length.greaterThan', 0);
  });
});

Then('user sees the workloads list', () => {
  cy.url().should('include', '/ossmconsole/workloads');
  cy.wait('@workloadsRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.get('table').should('be.visible');
    cy.get('table tbody tr').should('have.length.greaterThan', 0);
  });
});

Then('user sees Istio Config list', () => {
  cy.url().should('include', '/ossmconsole/istio');
  cy.wait('@istioConfigRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.getBySel('istio-actions-toggle').should('be.visible');
    cy.getBySel('refresh-button').should('be.visible');
    cy.get('table').should('be.visible');
  });
});

Then(`user sees the {string} traffic graph`, (ns: string) => {
  cy.url().should('include', '/ossmconsole/graph');
  cy.wait('@graphNamespaces').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
    cy.get('#pft-graph').should('be.visible');
    cy.get('div#summary-panel-graph-heading').find(`div#ns-${ns}`).should('be.visible');
  });
});

Then('user sees the mesh side panel', () => {
  cy.url().should('include', '/ossmconsole/mesh');
  cy.get('#mesh-container').should('be.visible');
  cy.wait('@meshRequest').then(interception => {
    cy.waitForReact();
    cy.get('#target-panel-mesh')
      .should('be.visible')
      .within(() => {
        const resp = interception.response;
        expect(resp?.statusCode).to.eq(200);
        expect(resp?.body.meshNames).to.not.equal(null);
        expect(resp?.body.meshNames.length).to.be.greaterThan(0);
        expect(resp?.body.meshNames).to.not.include('');
        // Check that each mesh name is displayed in the UI
        resp?.body.meshNames.forEach((meshName: string) => {
          cy.contains(`Mesh: ${meshName}`);
        });
      });
  });
});

Then('user sees the troubleshooting page', () => {
  cy.url().should('include', '/ossmconsole/troubleshooting');
  cy.getBySel('troubleshooting-page').should('be.visible');
  cy.getBySel('ai-troubleshooting').should('be.visible');
  cy.wait('@troubleshootingRequest').then(interception => {
    expect(interception.response?.statusCode).to.eq(200);
  });
});

Then('user sees the Fix it with AI button', () => {
  cy.getBySel('ai-troubleshooting').should('be.visible');
  cy.getBySel('ai-troubleshooting-fix-with-ai').should('be.visible');
});

Then('user does not see the Fix it with AI button', () => {
  cy.getBySel('ai-troubleshooting').should('be.visible');
  cy.getBySel('ai-troubleshooting-fix-with-ai').should('not.exist');
});
