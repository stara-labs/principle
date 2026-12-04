Feature: Local synthetic application

  Scenario: Compose serves and preserves synthetic data and reports database outages
    Given the disposable stack started normally
    Then PostgreSQL, the API and the browser show "Synthetic sample return"
    When I edit the return fixture in PostgreSQL to "Synthetic edited return"
    Then PostgreSQL, the API and the browser show "Synthetic edited return"
    When I stop the database while the API is serving
    Then the same API container reports readiness status 503
    When I start the database again
    Then the same API container reports readiness status 200
    When I start the stopped stack normally with the same volume
    Then PostgreSQL, the API and the browser show "Synthetic edited return"
    And PostgreSQL contains exactly one record for each seed key
