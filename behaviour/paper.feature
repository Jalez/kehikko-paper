Feature: Paper

  @UC-PAPER-1
  Scenario: I import a venue template
    Given a venue folder includes figures and build files
    When I start a paper from that folder
    Then only the class, source and figures are copied

  @UC-PAPER-2
  Scenario: I follow the current space
    Given Root shows the paper frame
    When I visit a section, return and visit an empty space
    Then I can start the missing section

  @UC-PAPER-3
  Scenario: I edit and rebuild my paper
    Given the first preview has been requested
    When I correct a typo
    Then the file saves, the PDF rebuilds and my next edit uses the saved revision

  @UC-PAPER-4
  Scenario: I resolve a conflicting edit
    Given another writer changed the same line
    When I type my correction
    Then I can take the disk version without losing their change

  @UC-PAPER-5
  Scenario: I write without a compiler
    Given there is no engine
    When I open the paper
    Then I see installation guidance and can save edits

  @UC-PAPER-6
  Scenario: I request the managed compiler
    Given the compiler offer is visible
    When I choose Install
    Then I see progress and can cancel the download

  @UC-PAPER-7
  Scenario: I locate selected source on the page
    Given a current PDF is open
    When I select the typo
    Then the preview marks it and waits for Show in PDF before moving

  @UC-PAPER-8
  Scenario: I return from the PDF to source
    Given the preview is ready
    When I press Fin on page two
    Then the editor selects that word

  @UC-PAPER-9
  Scenario: I find words across sheets
    Given the PDF has searchable sheets
    When I search for a repeated word
    Then next and previous wrap with one current result

  @UC-PAPER-10
  Scenario: I assign a chapter to a part
    Given the results chapter is open
    When I choose the results part
    Then the assignments are saved together and the canvas hears about it

  @UC-PAPER-11
  Scenario: I preview one part
    Given the whole paper is visible
    When I pick the method
    Then its own PDF opens with the paper’s page numbers

  @UC-PAPER-12
  Scenario: I inspect changes made on disk
    Given a writer added and removed words
    When I open Changes
    Then the list shows both differences and offers Cancel

  @UC-PAPER-13
  Scenario: I cancel a group of file changes
    Given two edits belong together and one has an alternative
    When I cancel the group
    Then the original source returns

  @UC-PAPER-14
  Scenario: I check compilation before accepting
    Given some suggestions compile and one breaks a heading
    When I open their review tags
    Then the broken change names its first error and the others say they compile

  @UC-PAPER-15
  Scenario: I answer suggestions in turn
    Given two suggestions are waiting
    When I walk to the first and reject it
    Then I can accept the next and each answer names its suggestion

  @UC-PAPER-16
  Scenario: I accept my own wording
    Given a suggestion is selected
    When I edit the wording and accept
    Then my replacement is sent with the decision

  @UC-PAPER-17
  Scenario: I explain a declined correction
    Given a suggestion changes a quoted misspelling
    When I decline with a reason and restart
    Then the agent can read my reason and the decision keeps its author and date

  @UC-PAPER-18
  Scenario: I commit the paper separately
    Given the project has a frame, a section and notes
    When I save the paper to Git
    Then the commit contains only the frame and section

  @UC-PAPER-19
  Scenario: An agent reads one branch of the paper
    Given Root includes several spaces
    When the agent requests the Auth space
    Then the reply includes descendants and excludes siblings and ancestors

  @UC-PAPER-20
  Scenario: I control automatic review and navigation
    Given a suggestion is waiting
    When I disable Jump and enable Auto accept
    Then the new setting saves and Jump explains why it is idle

  @UC-PAPER-21
  Scenario: Protect an existing draft
    Given I choose a paper with separate sections
    When I start it and try to replace it with an article
    Then the original outline and bibliography remain

  @UC-PAPER-22
  Scenario: I read the live project paper without pinning
    Given the project paper is visible at Root
    When I visit Login and return to Root
    Then the paper stays uncovered and receives changes through the original stream

  @UC-PAPER-23
  Scenario: I switch between chapter spaces in one open paper
    Given a parent and two chapters each have a section.tex
    When I visit both chapters then the parent and Root
    Then the editor and footer follow every selection

  @UC-PAPER-24
  Scenario: I reopen an unsaved draft in the same tab
    Given I have typed a draft that has not yet been saved
    When I close the editor before autosave and reopen it in the same tab
    Then the reopened editor restores my draft and saves it once
