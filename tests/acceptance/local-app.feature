Feature: Local application foundation

  Scenario: A fresh stack serves synthetic data and reports database outages
    Given the documented Compose startup has completed with a fresh volume
    Then the browser shows the seeded synthetic practice
    When the database fixture adds a distinct synthetic record
    Then the browser shows the added record after reload
    When I stop and start the full stack with the same volume
    Then the browser shows the added record after reload
    And the seeded record is present exactly once
    When the database stops while the API stays running
    Then API readiness returns service unavailable
    When the database starts again
    Then API readiness recovers
