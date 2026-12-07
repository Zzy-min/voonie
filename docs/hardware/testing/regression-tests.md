# 回归测试集与执行记录 (Regression Tests)

## 1. 固件 Host 模拟器与策略测试 (40 passed in 13.90s)
运行测试命令：
```powershell
& "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\pytest.exe" -v "C:\Users\Lenovo\.codex\hardware\voonie\20261023\known-issues\tests"
```

测试集清单及结果：
- `test_candidate_firmware_regressions[story-history-history_policy_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[story-history-selection_publish_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[device-controls-control_policy_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[device-controls-volume_persistence_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[device-controls-status_publish_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[firmware-fix-delivery_policy_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[firmware-fix-queue_selection_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[voice-playback-voice_policy_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[speech-output-20261021-output_transition_test.c]` : **PASSED**
- `test_candidate_firmware_regressions[speech-output-20261021-mute_verification_test.c]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[deleted_selection]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[deleted_anchor]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[deleted_poll]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[fallback_once]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[latest_missing]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[unauthorized]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[forbidden]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[server_error]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[cancelled]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[recovery_cancelled]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[recovery_race]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[cached_playback]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[deadline]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[short_60ms]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[short_zero]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[short_boundary]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[one_second]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[long_recording]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[checkpoint_failure]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[short_checkpoint_failure]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[record_short]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[record_one_second]` : **PASSED**
- `test_known_issues.py::test_actual_firmware[record_checkpoint_failure]` : **PASSED**
- `test_known_issues.py::test_status_scan[ignored_short]` : **PASSED**
- `test_known_issues.py::test_status_scan[short_with_pending]` : **PASSED**
- `test_known_issues.py::test_status_scan[short_with_done]` : **PASSED**
- `test_known_issues.py::test_status_scan[short_with_failed]` : **PASSED**
- `test_known_issues.py::test_status_scan[foreign_short]` : **PASSED**
- `test_known_issues.py::test_status_scan[unknown]` : **PASSED**
- `test_known_issues.py::test_status_scan[recording]` : **PASSED**

## 2. 后端硬件与语音对话集成测试 (17 passed in 24.39s)
运行测试命令：
```powershell
$env:PYTHONPATH="C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage;C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend"; & "C:\Users\Lenovo\.codex\tools\voonie-hardware-venv\Scripts\pytest.exe" -v "C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend\tests\test_hardware.py" "C:\Users\Lenovo\.codex\hardware\voonie\20261019\story-history\backend-stage\voonie\backend\tests\test_hardware_chat.py"
```

测试集清单及结果：
- `test_hardware.py::test_pair_claim_auth_isolation_and_revoke` : **PASSED**
- `test_hardware.py::test_recording_retry_exactly_once_and_preserves_user_edit` : **PASSED**
- `test_hardware.py::test_failed_asr_is_retryable_without_fake_diary` : **PASSED**
- `test_hardware.py::test_pairing_expiry_and_upload_validation` : **PASSED**
- `test_hardware.py::test_restart_recovers_durable_recording_without_duplicate` : **PASSED**
- `test_hardware.py::test_revocation_during_asr_prevents_publication` : **PASSED**
- `test_hardware.py::test_pair_creation_has_a_bounded_quota` : **PASSED**
- `test_hardware.py::test_hardware_never_uses_mock_asr` : **PASSED**
- `test_hardware.py::test_large_unauthenticated_upload_rejected_before_form_parser` : **PASSED**
- `test_hardware.py::test_chunked_upload_limit_does_not_invoke_parser` : **PASSED**
- `test_hardware.py::test_revoke_serializes_with_final_publication` : **PASSED**
- `test_hardware_chat.py::test_chat_unauthenticated` : **PASSED**
- `test_hardware_chat.py::test_chat_unclaimed` : **PASSED**
- `test_hardware_chat.py::test_chat_invalid_audio` : **PASSED**
- `test_hardware_chat.py::test_chat_successful_flow` : **PASSED**
- `test_hardware_chat.py::test_chat_out_of_scope_boundary` : **PASSED**
- `test_hardware_chat.py::test_chat_revoked_device` : **PASSED**
