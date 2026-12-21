# What Paper is for

These journeys follow the README and the existing developer and user guides.
Keep each ID stable. Each tag in [the feature](../behaviour/paper.feature)
selects one scenario. Run `bun test` as in CI. Step definitions live beside
their fixtures, so the scenarios use the same setup and teardown as regression tests.

- **UC-PAPER-1** I import a venue template.
- **UC-PAPER-2** I follow the current space.
- **UC-PAPER-3** I edit and rebuild my paper.
- **UC-PAPER-4** I resolve a conflicting edit.
- **UC-PAPER-5** I write without a compiler.
- **UC-PAPER-6** I request the managed compiler.
- **UC-PAPER-7** I locate selected source on the page.
- **UC-PAPER-8** I return from the PDF to source.
- **UC-PAPER-9** I find words across sheets.
- **UC-PAPER-10** I assign a chapter to a part.
- **UC-PAPER-11** I preview one part.
- **UC-PAPER-12** I inspect changes made on disk.
- **UC-PAPER-13** I cancel a group of file changes.
- **UC-PAPER-14** I check compilation before accepting.
- **UC-PAPER-15** I answer suggestions in turn.
- **UC-PAPER-16** I accept my own wording.
- **UC-PAPER-17** I explain a declined correction.
- **UC-PAPER-18** I commit the paper separately.
- **UC-PAPER-19** An agent reads one branch of the paper.
- **UC-PAPER-20** I control automatic review and navigation.
- **UC-PAPER-21** I start from a built-in template and keep my work if I start again.
- **UC-PAPER-22** I read the live project paper without pinning.
- **UC-PAPER-23** I switch between chapter spaces in one open paper.
- **UC-PAPER-24** I reopen an unsaved draft in the same tab.
