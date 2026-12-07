import importlib.util
from pathlib import Path

import pytest

module_spec = importlib.util.spec_from_file_location("speech_evaluation", Path(__file__).resolve().parents[2] / "deploy/speech-evaluation/evaluate.py")
evaluation = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(evaluation)


def test_character_errors_and_latency_are_weighted_by_reference_length():
    result = evaluation.score([
        {"id": "a", "reference": "今天去公园。", "kind": "synthetic"},
        {"id": "b", "reference": "下雨。", "kind": "synthetic"},
    ], [{"id": "a", "text": "今天去公圆。", "seconds": 2}, {"id": "b", "text": "下雨！", "seconds": 4}])
    assert result["character_error_rate"] == 1 / 7
    assert result["median_seconds"] == 3
    assert result["streaming_first_text_seconds"] is None


def test_missing_or_duplicate_results_cannot_masquerade_as_complete():
    cases = [{"id": "a", "reference": "测试", "kind": "synthetic"}]
    with pytest.raises(ValueError):
        evaluation.score(cases, [])
    with pytest.raises(ValueError):
        evaluation.score(cases, [{"id": "a", "text": "测试", "seconds": 1}] * 2)


def test_audio_manifest_cannot_escape_selected_directory(tmp_path):
    root = tmp_path / "selected"
    root.mkdir()
    private = tmp_path / "private.wav"
    private.write_bytes(b"private")
    with pytest.raises(ValueError):
        evaluation.audio_path(root, "../private.wav")
    with pytest.raises(ValueError):
        evaluation.audio_path(root, str(private))
