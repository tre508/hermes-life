"""Guard the §11 standalone-outcome classifier (workflow_status.classify_standalone).

The Results library's Research and Artifacts buckets are derived here, not guessed:
directed-study runs -> 'research', outcomes that produced a concrete deliverable ->
'artifact', and any read-only/verification/analysis outcome conservatively -> 'report'.
These cases pin the derivation so the labels never silently drift.
"""
from hermes_life.workflow_status import classify_standalone


def test_study_workflow_is_research():
    # The real directed-study runs carry this literal prompt header.
    assert classify_standalone({
        'prompt': 'STUDY WORKFLOW — The Linux Command Line (TLCL) 25.12A\nThis is unit 1 of the study',
        'result': 'PDF pages 18-25 processed and study file updated.',
        'kind': None,
    }) == 'research'


def test_produced_file_is_artifact():
    assert classify_standalone({
        'prompt': '',
        'result': 'Done. The spec went from 261 lines to 378 and I wrote config/hermes-life.env.',
        'kind': None,
    }) == 'artifact'


def test_linecount_change_is_artifact():
    assert classify_standalone({
        'prompt': '',
        'result': 'Bumped the parser: it grew from 120 to 340 lines and compiles clean.',
        'kind': None,
    }) == 'artifact'


def test_verification_only_is_report_even_with_path():
    # A verification run that cites a path but produced nothing must NOT be an artifact.
    assert classify_standalone({
        'prompt': '',
        'result': 'Re-verified the unit end to end. nothing to flag. Source: /x/spec.md.',
        'kind': None,
    }) == 'report'


def test_read_only_analysis_is_report():
    assert classify_standalone({
        'prompt': '',
        'result': 'Alright, I have the full picture. Here is the current state of the project.',
        'kind': None,
    }) == 'report'


def test_explicit_provenance_kind_wins():
    assert classify_standalone({'kind': 'research'}) == 'research'
    assert classify_standalone({'kind': 'artifact'}) == 'artifact'
    assert classify_standalone({'kind': ''}) == 'report'