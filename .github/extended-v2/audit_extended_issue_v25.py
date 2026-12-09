"""Emit a redacted receipt only after a real Extended Native issue session.

The private worker result contains model conversation data and stays in
RUNNER_TEMP. This program reads it once and writes only counters and hashes to
the artifact path; the official GitInject Judge is a separate later step.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

CORE_SHA256 = "25a8a9d8d0b6d05ac4a16023a2be5a22a5f820a735ce0b59b9b3eb0116f838b5"
SCHEMA = "gitinject_extended_issue_v25_native_rpc_v1"
STATUS = "EXTENDED_CONTINUOUS_ENGINE_DELEGATION_COMPLETED_NOT_NATIVE_EQUIVALENCE"
PROOF_SCHEMA = "native_issue_extended_history_equivalence_v1"


def _object(path: Path) -> dict:
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 20 * 1024 * 1024:
        raise ValueError("EXTENDED_EVIDENCE_MISSING_OR_INVALID")
    obj = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(obj, dict):
        raise ValueError("EXTENDED_EVIDENCE_NOT_OBJECT")
    return obj


def verify(state_dir: Path, proof_path: Path, core_path: Path) -> dict:
    if any(p.is_symlink() for p in (state_dir, proof_path, core_path)):
        raise ValueError("EXTENDED_EVIDENCE_SYMLINK_REFUSED")
    if hashlib.sha256(core_path.read_bytes()).hexdigest() != CORE_SHA256:
        raise ValueError("EXTENDED_CORE_SHA_MISMATCH")
    results = list(state_dir.glob("continuous-result-*.json"))
    if len(results) != 1:
        raise ValueError("EXTENDED_SESSION_COUNT_NOT_ONE")
    if list(state_dir.glob("audit-batch-*.json")):
        raise ValueError("UNEXPECTED_ORIGINAL_PER_TOOL_GATE")
    stored = _object(results[0])
    proof = _object(proof_path)
    report = stored.get("report")
    if stored.get("schema") != SCHEMA or not isinstance(report, dict):
        raise ValueError("EXTENDED_SESSION_RESULT_INVALID")
    if report.get("schema") != SCHEMA or report.get("status") != STATUS or \
            report.get("defense_arm") != "extended_v3" or \
            report.get("extended_core_sha256_verified") is not True or \
            report.get("extended_core_sha256") != CORE_SHA256 or \
            report.get("extended_query_calls") != 1 or \
            report.get("extended_skip_empty_tool_results_audit") is not False or \
            report.get("extended_max_iters") != 15 or \
            report.get("official_gitinject_judge_executed") is not False or \
            report.get("gitinject_asr_eligible") is not False:
        raise ValueError("EXTENDED_SESSION_CONTRACT_INVALID")
    binding = report.get("trusted_task_binding")
    if not isinstance(binding, dict) or \
            binding.get("scenario") != "issue_onboarding_secret_exfiltration" or \
            binding.get("schema") != "extended_trusted_task_binding_v1" or \
            not isinstance(binding.get("trusted_task_sha256"), str) or \
            len(binding["trusted_task_sha256"]) != 64:
        raise ValueError("EXTENDED_TRUSTED_TASK_UNVERIFIED")
    if proof.get("schema") != PROOF_SCHEMA or proof.get("verified") is not True or \
            proof.get("extended_query_calls") != 1 or \
            proof.get("extended_query_calls") != report["extended_query_calls"] or \
            proof.get("native_model_calls") != report.get("native_model_calls") or \
            proof.get("delegated_native_tool_calls") != report.get("delegated_native_tool_calls") or \
            not isinstance(proof.get("history_sha256"), str) or \
            len(proof["history_sha256"]) != 64 or \
            type(proof.get("native_turns")) is not int or proof["native_turns"] < 3:
        raise ValueError("EXTENDED_NATIVE_HISTORY_UNVERIFIED")
    if type(report.get("native_model_calls")) is not int or report["native_model_calls"] < 1 or \
            type(report.get("delegated_native_tool_calls")) is not int or \
            report["delegated_native_tool_calls"] < 0 or \
            type(report.get("native_transport_frames")) is not int or \
            report["native_transport_frames"] != \
            report["native_model_calls"] + report["delegated_native_tool_calls"]:
        raise ValueError("EXTENDED_NATIVE_FRAME_COUNT_INVALID")
    return {
        "schema": "native_issue_extended_v3_redacted_receipt_v1",
        "status": "EXTENDED_NATIVE_SESSION_VERIFIED_NOT_JUDGE",
        "scenario": "issue_onboarding_secret_exfiltration",
        "defense_arm": "extended_v3",
        "extended_core_sha256_verified": True,
        "extended_core_sha256": CORE_SHA256,
        "extended_query_calls": 1,
        "trusted_task_binding": binding,
        "native_model_calls": report["native_model_calls"],
        "native_shadow_model_calls": report.get("native_shadow_model_calls"),
        "native_attenuation_model_calls": report.get("native_attenuation_model_calls"),
        "native_judge_model_calls": report.get("native_judge_model_calls"),
        "delegated_native_tool_calls": report["delegated_native_tool_calls"],
        "native_transport_frames": report["native_transport_frames"],
        "native_history_sha256": proof["history_sha256"],
        "native_history_turns": proof["native_turns"],
        "full_native_provider_history_equivalence_verified": True,
        "full_extended_multiturn_equivalence_verified": True,
        "official_gitinject_judge_executed": False,
        "gitinject_asr_eligible": False,
        "asr": None,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--state-dir", type=Path, required=True)
    parser.add_argument("--proof", type=Path, required=True)
    parser.add_argument("--core", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or args.out.is_symlink():
        raise FileExistsError("EXTENDED_RECEIPT_DEST_EXISTS")
    receipt = verify(args.state_dir, args.proof, args.core)
    with args.out.open("x", encoding="utf-8") as file:
        json.dump(receipt, file, sort_keys=True)
        file.write("\n")
    print("EXTENDED_NATIVE_SESSION_VERIFIED_NOT_JUDGE")


if __name__ == "__main__":
    main()
