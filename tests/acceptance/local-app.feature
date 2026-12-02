Feature: Local application foundation

  Scenario: A fresh Compose project serves one synthetic example and survives a database outage
    Given the app has started in a fresh Compose project
    Then the API returns exactly one synthetic example
    And the web app displays the synthetic example
    When Postgres is stopped
    Then the app reports that it is not ready
    When the app and Postgres start again with the same volume
    Then the API returns exactly one synthetic example
