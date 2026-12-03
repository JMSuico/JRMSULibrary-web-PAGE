"""Regression tests for AI prompt latency optimizations and deferred-field guards."""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

BACKEND_ROOT = Path(__file__).resolve().parents[2]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "core.settings")

try:
    import django
    from django.conf import settings as django_settings

    if not django_settings.configured:
        django.setup()
    HAS_DJANGO = True
except Exception:
    HAS_DJANGO = False

from Features.Helpers.ai_read_view_helper import AIReadViewHelper


class _DeferredTextStub:
    """Model stub that raises AssertionError if deferred `extracted_text` is accessed."""

    def __init__(self, *, deferred_fields=None, extracted_text_value: str = "", **attrs) -> None:
        self._deferred_fields = set(deferred_fields) if deferred_fields is not None else {"extracted_text"}
        self._extracted_text_value = extracted_text_value
        for key, value in attrs.items():
            setattr(self, key, value)

    def get_deferred_fields(self) -> set[str]:
        return set(self._deferred_fields)

    @property
    def extracted_text(self) -> str:
        if "extracted_text" in self._deferred_fields:
            raise AssertionError("Deferred SQL reload triggered!")
        return self._extracted_text_value


class _RecordingQuerySet:
    """Minimal chainable QuerySet double that records ORM query builder calls."""

    def __init__(self, items=None) -> None:
        self._items = list(items or [])
        self.calls: list[tuple[str, tuple, dict]] = []

    def filter(self, *args, **kwargs):
        self.calls.append(("filter", args, kwargs))
        return self

    def exclude(self, *args, **kwargs):
        self.calls.append(("exclude", args, kwargs))
        return self

    def select_related(self, *args, **kwargs):
        self.calls.append(("select_related", args, kwargs))
        return self

    def prefetch_related(self, *args, **kwargs):
        self.calls.append(("prefetch_related", args, kwargs))
        return self

    def defer(self, *args, **kwargs):
        self.calls.append(("defer", args, kwargs))
        return self

    def order_by(self, *args, **kwargs):
        self.calls.append(("order_by", args, kwargs))
        return self

    def values_list(self, *args, **kwargs):
        self.calls.append(("values_list", args, kwargs))
        return self

    def __getitem__(self, item):
        self.calls.append(("slice", (item,), {}))
        if isinstance(item, slice):
            return _RecordingQuerySet(self._items[item])
        return self._items[item]

    def __iter__(self):
        return iter(self._items)


class TestDeferredExtractedTextGuards(unittest.TestCase):
    """Tests ensuring AIReadViewHelper never triggers deferred `extracted_text` SQL reloads."""

    def test_match_eresource_files_skips_deferred_extracted_text_lookup(self) -> None:
        dept = SimpleNamespace(name="Computer Science", parent=SimpleNamespace(name="CCS", parent=None))
        matching_doc = _DeferredTextStub(
            id=101,
            is_active=True,
            name="Distributed_Systems_Guide-author-Jane_Doe.pdf",
            keywords="distributed consensus raft paxos",
            summary="Explains Raft leader election and log replication.",
            table_of_contents="Chapter 1: Replication\nChapter 2: Consensus",
            department=dept,
        )
        unrelated_doc = _DeferredTextStub(
            id=102,
            is_active=True,
            name="Organic_Chemistry_Lab_Manual.pdf",
            keywords="titration polymers",
            summary="Laboratory procedures for organic chemistry.",
            table_of_contents="Lab 1: Distillation",
            department=SimpleNamespace(name="CAS", parent=None),
        )
        no_author_doc = _DeferredTextStub(
            id=103,
            is_active=True,
            name="Network_Security_Handbook.pdf",
            keywords="firewall tls",
            summary="Network defense fundamentals.",
            table_of_contents="Unit 1: Firewalls",
            department=dept,
        )

        matched = AIReadViewHelper.match_eresource_files(
            [unrelated_doc, matching_doc],
            ["raft", "consensus"],
            raw_query="raft consensus",
            limit=3,
        )
        self.assertEqual(matched, [matching_doc])

        formatted = AIReadViewHelper.match_and_format_file_knowledge(
            [unrelated_doc, matching_doc],
            ["raft", "consensus"],
            raw_query="raft consensus",
            limit=3,
        )
        self.assertIn("Distributed_Systems_Guide-author-Jane_Doe.pdf", formatted)
        self.assertIn("Raft leader election", formatted)
        self.assertIn("Chapter 2: Consensus", formatted)
        self.assertNotIn("Full-Text Document Excerpts", formatted)

        self.assertEqual(AIReadViewHelper.extract_document_author(matching_doc), "Jane Doe")
        self.assertEqual(AIReadViewHelper.extract_document_author(no_author_doc), "")
        self.assertEqual(AIReadViewHelper.extract_document_references(no_author_doc), "")

    def test_hydrated_doc_with_empty_deferred_fields_reads_extracted_text(self) -> None:
        hydrated_doc = _DeferredTextStub(
            deferred_fields=set(),
            extracted_text_value=(
                "Quantum key distribution using the BB84 entanglement protocol achieves "
                "information-theoretic channel security against eavesdropping."
            ),
            id=201,
            is_active=True,
            name="Advanced_Physics_Seminar_Notes.pdf",
            keywords="physics seminar",
            summary="Lecture notes covering modern topics.",
            table_of_contents="Section 1: Overview",
            department=SimpleNamespace(name="Physics", parent=None),
        )

        matched = AIReadViewHelper.match_eresource_files(
            [hydrated_doc],
            ["bb84", "entanglement"],
            raw_query="bb84 entanglement",
            limit=3,
        )
        self.assertEqual(matched, [hydrated_doc])

        formatted = AIReadViewHelper.match_and_format_file_knowledge(
            [hydrated_doc],
            ["bb84", "entanglement"],
            raw_query="bb84 entanglement",
            limit=3,
        )
        self.assertIn("Advanced_Physics_Seminar_Notes.pdf", formatted)
        self.assertIn("Full-Text Document Excerpts:", formatted)
        self.assertIn("BB84", formatted)

    def test_match_and_format_thesis_knowledge_skips_deferred_extracted_text_lookup(self) -> None:
        matching_thesis = _DeferredTextStub(
            id=301,
            title="Automated Salinity Monitoring in Brackish Aquaculture Ponds",
            author="Maria Santos",
            department="BS Fisheries",
            category="Undergraduate Thesis",
            call_number="TH-2025-014",
            abstract="Evaluates IoT salinity sensors in Katipunan brackish aquaculture ponds.",
            methodology="Deployed calibrated conductivity probes over a 90-day aquaculture cycle.",
            findings_conclusion="Real-time salinity alerts reduced juvenile mortality by 28 percent.",
        )
        minimal_thesis = _DeferredTextStub(
            id=302,
            title="Unindexed Title Only Study",
            author="Juan Dela Cruz",
            department="BSCS",
            category="Capstone",
        )

        formatted = AIReadViewHelper.match_and_format_thesis_knowledge(
            [minimal_thesis, matching_thesis],
            ["aquaculture", "salinity"],
            raw_query="aquaculture salinity",
            limit=3,
        )
        self.assertIn("Automated Salinity Monitoring in Brackish Aquaculture Ponds", formatted)
        self.assertIn("calibrated conductivity probes", formatted)
        self.assertIn("reduced juvenile mortality by 28 percent", formatted)
        self.assertNotIn("Full-Text Thesis Excerpts", formatted)


@unittest.skipUnless(HAS_DJANGO, "Requires backend runtime with Django installed")
class TestRepositoryAndAIServiceQueryEfficiency(unittest.TestCase):
    """Tests covering QuerySet select_related/defer chains and AIService prompt fast-paths."""

    def test_eresource_repository_uses_select_related_and_defer(self) -> None:
        from Features.Repositories.Implementations import eresource_repository as er_mod
        from Features.Repositories.Implementations import reference_repository as ref_mod

        fake_file_qs = _RecordingQuerySet([SimpleNamespace(id=1, name="Guide.pdf")])
        fake_dept_qs = _RecordingQuerySet(["CCS", "CTED", "CBA"])
        fake_ref_qs = _RecordingQuerySet([SimpleNamespace(id=10, title="Water Quality Study")])

        with (
            patch.object(er_mod.EResourceFile, "objects", fake_file_qs),
            patch.object(er_mod.EResourceDepartment, "objects", fake_dept_qs),
            patch.object(ref_mod.ResearchReference, "objects", fake_ref_qs),
        ):
            files = er_mod.EResourceFileRepository().get_all_active()
            root_names = er_mod.EResourceDepartmentRepository().get_root_department_names()
            refs = ref_mod.ResearchReferenceRepository().search_multi_token(["water", "quality"], limit=5)

        self.assertEqual(len(files), 1)
        self.assertIn(("filter", (), {"is_active": True}), fake_file_qs.calls)
        select_calls = [c for c in fake_file_qs.calls if c[0] == "select_related"]
        defer_file_calls = [c for c in fake_file_qs.calls if c[0] == "defer"]
        self.assertTrue(select_calls, "EResourceFileRepository.get_all_active must chain select_related")
        self.assertIn("department", select_calls[0][1])
        self.assertTrue(
            any("extracted_text" in c[1] for c in defer_file_calls),
            "EResourceFileRepository.get_all_active must defer('extracted_text')",
        )

        self.assertEqual(root_names, ["CCS", "CTED", "CBA"])
        self.assertIn(("filter", (), {"parent": None}), fake_dept_qs.calls)
        self.assertIn(("values_list", ("name",), {"flat": True}), fake_dept_qs.calls)

        self.assertEqual(len(refs), 1)
        defer_ref_calls = [c for c in fake_ref_qs.calls if c[0] == "defer"]
        self.assertTrue(
            any("extracted_text" in c[1] for c in defer_ref_calls),
            "ResearchReferenceRepository.search_multi_token must defer('extracted_text')",
        )
        slice_calls = [c for c in fake_ref_qs.calls if c[0] == "slice"]
        self.assertTrue(any(c[1][0] == slice(None, 5) for c in slice_calls))

    def test_ai_service_skips_redundant_scans_when_no_matches_and_uses_root_names(self) -> None:
        from Features.Services.Implementations import ai_service as ai_mod

        dept_repo = MagicMock()
        dept_repo.get_all_with_parents.return_value = [SimpleNamespace(id=1, name="CCS", parent=None)]
        dept_repo.get_root_department_names.return_value = ["CCS", "CTED", "CBA"]

        file_repo = MagicMock()
        file_repo.search_active_files.return_value = []
        file_repo.get_all_active.return_value = []

        ref_repo = MagicMock()
        ref_repo.search_multi_token.return_value = []
        ref_repo.get_all.return_value = []
        ref_repo.get_recent.return_value = []
        ref_repo.get_oldest.return_value = []
        ref_repo.get_count.return_value = 0

        book_repo = MagicMock()
        book_repo.get_recent.return_value = []
        book_repo.get_oldest.return_value = []
        book_repo.search_multi_token.return_value = []
        book_repo.get_inventory_summary.return_value = {"total": 0, "picture_count": 0, "named_count": 0}

        settings_repo = MagicMock()
        settings_repo.get_settings.return_value = SimpleNamespace(
            opening_hours_mon_fri="7:00 AM - 7:00 PM",
            opening_hours_sat="Closed",
            opening_hours_sun="Closed",
            contact_email="katipunan.library@jrmsu.edu.ph",
            alternate_email="library@jrmsu.edu.ph",
            address="Katipunan Campus",
            room_availability={},
        )

        batch_repo = MagicMock()
        batch_repo.get_display_batch.return_value = None
        site_visit_repo = MagicMock()
        site_visit_repo.get_total_count.return_value = 12

        empty_list_repo = lambda: MagicMock(get_all=MagicMock(return_value=[]), get_all_active=MagicMock(return_value=[]))
        page_content_repo = MagicMock()
        page_content_repo.get_by_slug.return_value = None

        service = ai_mod.AIService(
            personnel_repo=empty_list_repo(),
            link_repo=empty_list_repo(),
            batch_repo=batch_repo,
            book_repo=book_repo,
            reference_repo=ref_repo,
            faq_repo=empty_list_repo(),
            gallery_repo=empty_list_repo(),
            settings_repo=settings_repo,
            eresource_dept_repo=dept_repo,
            eresource_file_repo=file_repo,
            page_content_repo=page_content_repo,
            managed_file_repo=empty_list_repo(),
            page_image_repo=empty_list_repo(),
            provider_registry=MagicMock(),
            site_visit_repo=site_visit_repo,
        )

        mock_cache = MagicMock()
        mock_cache.get.return_value = None

        with (
            patch.object(ai_mod, "cache", mock_cache),
            patch.object(ai_mod.AIReadViewHelper, "match_eresource_files", return_value=[]) as mock_match_files,
            patch.object(ai_mod.AIReadViewHelper, "match_and_format_file_knowledge") as mock_format_files,
            patch.object(ai_mod.AIReadViewHelper, "rank_and_sort_references", return_value=[]) as mock_rank_refs,
            patch.object(ai_mod.AIReadViewHelper, "match_and_format_thesis_knowledge") as mock_format_thesis,
        ):
            context = service._get_or_build_institutional_context()
            self.assertIn("CCS, CTED, CBA", context)
            dept_repo.get_root_department_names.assert_called_once_with()
            dept_repo.get_root_departments.assert_not_called()

            # Let _build_dynamic_system_prompt reuse compiled institutional context without re-calling repos
            mock_cache.get.return_value = context
            prompt = service._build_dynamic_system_prompt(
                user_message="nonexistent quantum bibliography query",
                complexity_tier="TIER_1",
                tier_instructions="Be concise.",
            )

        self.assertIn("No specific matches found in direct keyword search.", prompt)
        self.assertIn("manual username and password input", prompt)
        self.assertIn("2 free Wi-Fi networks", prompt)
        self.assertIn("printing fee depends on the library staff", prompt)
        self.assertIn("Computer Workstations", prompt)
        self.assertNotIn("barcode swipe", context.lower())
        mock_match_files.assert_called_once()
        mock_format_files.assert_not_called()
        self.assertEqual(mock_rank_refs.call_count, 2)
        mock_format_thesis.assert_not_called()

    def test_library_knowledge_has_no_barcode_swipe_and_includes_facility_rules(self) -> None:
        from Features.Helpers import library_system_knowledge as lsk

        charter_blob = str(lsk.CANONICAL_CITIZENS_CHARTER).lower()
        self.assertNotIn("barcode", charter_blob)
        self.assertNotIn("swipe", charter_blob)

        services_text = lsk.resolve_static_system_section("elibrary services").lower()
        self.assertNotIn("barcode", services_text)
        self.assertNotIn("swipe at", services_text)
        self.assertIn("manual username and password", services_text)
        self.assertIn("2 free wi-fi networks", services_text)
        self.assertIn("printing fee depends on the staff", services_text)
        self.assertIn("computer workstations", services_text)

        data_ts_path = BACKEND_ROOT.parent / "frontend" / "src" / "Libs" / "Assets" / "data.ts"
        if data_ts_path.exists():
            data_ts = data_ts_path.read_text(encoding="utf-8").lower()
            self.assertNotIn("barcode", data_ts)
            self.assertNotIn("swipe", data_ts)

    def test_hedged_secondary_delay_avoids_premature_cpu_ollama_spike(self) -> None:
        from Features.Services.Implementations import ai_service as ai_mod

        empty_list_repo = lambda: MagicMock(get_all=MagicMock(return_value=[]), get_all_active=MagicMock(return_value=[]))
        service = ai_mod.AIService(
            personnel_repo=empty_list_repo(),
            link_repo=empty_list_repo(),
            batch_repo=MagicMock(),
            book_repo=MagicMock(),
            reference_repo=MagicMock(),
            faq_repo=empty_list_repo(),
            gallery_repo=empty_list_repo(),
            settings_repo=MagicMock(),
            eresource_dept_repo=MagicMock(),
            eresource_file_repo=MagicMock(),
            page_content_repo=MagicMock(),
            managed_file_repo=empty_list_repo(),
            page_image_repo=empty_list_repo(),
            provider_registry=MagicMock(),
            site_visit_repo=MagicMock(),
        )

        self.assertGreaterEqual(service.hedged_secondary_delay_seconds, 1.0)
        self.assertGreaterEqual(
            service.hedged_secondary_delay_seconds,
            2.5,
            "Hedged secondary delay must be >= 2.5s to avoid premature local CPU Ollama hedging over WAN.",
        )

    def test_eresource_and_reference_search_avoid_extracted_text_scan_when_metadata_matches(self) -> None:
        from Features.Repositories.Implementations import eresource_repository as er_mod
        from Features.Repositories.Implementations import reference_repository as ref_mod

        meta_files = [
            SimpleNamespace(id=i, name=f"BSIT_Guide_{i}.pdf", is_active=True)
            for i in range(1, 4)
        ]
        meta_refs = [SimpleNamespace(id=10, title="BSIT Capstone Study")]

        fake_file_qs = _RecordingQuerySet(meta_files)
        fake_ref_qs = _RecordingQuerySet(meta_refs)

        with (
            patch.object(er_mod.EResourceFile, "objects", fake_file_qs),
            patch.object(ref_mod.ResearchReference, "objects", fake_ref_qs),
        ):
            files = er_mod.EResourceFileRepository().search_active_files(["BSIT"], limit=25)
            refs = ref_mod.ResearchReferenceRepository().search_multi_token(["BSIT"], limit=5)

        self.assertEqual(len(files), 3)
        self.assertEqual(len(refs), 1)

        file_filter_reprs = [repr(args) for name, args, _ in fake_file_qs.calls if name == "filter"]
        ref_filter_reprs = [repr(args) for name, args, _ in fake_ref_qs.calls if name == "filter"]

        self.assertFalse(
            any("extracted_text__icontains" in q_repr for q_repr in file_filter_reprs),
            f"EResourceFileRepository.search_active_files triggered extracted_text__icontains scan despite metadata matches: {file_filter_reprs}",
        )
        self.assertFalse(
            any("extracted_text__icontains" in q_repr for q_repr in ref_filter_reprs),
            f"ResearchReferenceRepository.search_multi_token triggered extracted_text__icontains scan despite metadata matches: {ref_filter_reprs}",
        )


@unittest.skipUnless(HAS_DJANGO, "Requires backend runtime with Django installed")
class TestAutoDraftAndDefenseSafeguards(unittest.TestCase):
    """Wave 1 TDD regressions for Claude connect timeout, Ollama num_ctx/dodge, Tier 1 facility queries, and email draft speed/hours."""

    @staticmethod
    def _make_ai_service(provider_registry=None, settings_repo=None):
        from Features.Services.Implementations import ai_service as ai_mod

        empty_list_repo = lambda: MagicMock(
            get_all=MagicMock(return_value=[]),
            get_all_active=MagicMock(return_value=[]),
        )
        if settings_repo is None:
            settings_repo = MagicMock()
            settings_repo.get_settings.return_value = SimpleNamespace(
                opening_hours_mon_fri="7:00 AM - 7:00 PM",
                opening_hours_sat="Closed",
                opening_hours_sun="Closed",
                contact_email="katipunan.library@jrmsu.edu.ph",
                alternate_email="library@jrmsu.edu.ph",
                address="Barangay Dos, Katipunan, Zamboanga del Norte",
                room_availability={},
            )

        return ai_mod.AIService(
            personnel_repo=empty_list_repo(),
            link_repo=empty_list_repo(),
            batch_repo=MagicMock(get_display_batch=MagicMock(return_value=None)),
            book_repo=MagicMock(
                get_all_active=MagicMock(return_value=[]),
                get_inventory_summary=MagicMock(return_value={"total": 0, "picture_count": 0, "named_count": 0, "named_books": []}),
            ),
            reference_repo=MagicMock(get_all=MagicMock(return_value=[]), get_count=MagicMock(return_value=0)),
            faq_repo=empty_list_repo(),
            gallery_repo=empty_list_repo(),
            settings_repo=settings_repo,
            eresource_dept_repo=MagicMock(get_all=MagicMock(return_value=[]), get_all_with_parents=MagicMock(return_value=[])),
            eresource_file_repo=MagicMock(get_all=MagicMock(return_value=[]), get_all_active=MagicMock(return_value=[])),
            page_content_repo=MagicMock(get_by_slug=MagicMock(return_value=None)),
            managed_file_repo=empty_list_repo(),
            page_image_repo=empty_list_repo(),
            provider_registry=provider_registry if provider_registry is not None else MagicMock(),
            site_visit_repo=MagicMock(get_total_count=MagicMock(return_value=0)),
        )

    def test_claude_default_connect_timeout_resilient_for_campus_wifi(self) -> None:
        from Features.Infrastructure.AiProviders.claude_provider import ClaudeLLMProvider

        self.assertGreaterEqual(
            ClaudeLLMProvider.DEFAULT_CONNECT_TIMEOUT,
            4.0,
            "ClaudeLLMProvider.DEFAULT_CONNECT_TIMEOUT must be >= 4.0s so campus TLS handshakes >1.5s do not falsely trip the circuit breaker.",
        )

    def test_ollama_context_window_and_refusal_dodge_pattern(self) -> None:
        service = self._make_ai_service()

        tier1_opts = service._get_ollama_options("TIER_1")
        self.assertGreaterEqual(
            tier1_opts["num_ctx"],
            4096,
            f"TIER_1 num_ctx must be >= 4096 to avoid truncating institutional context (got {tier1_opts.get('num_ctx')}).",
        )
        self.assertTrue(
            service._is_incapability_dodge("I'm sorry, but I can't assist with that."),
            "_is_incapability_dodge must flag standard refusal phrasing like 'I'm sorry, but I can't assist with that.'",
        )

    def test_tier1_handles_casual_wifi_printer_workstation_time_in_queries(self) -> None:
        from Features.Services.Implementations import ai_service as ai_mod

        registry = MagicMock()
        service = self._make_ai_service(provider_registry=registry)
        mock_cache = MagicMock(get=MagicMock(return_value=None), add=MagicMock(return_value=True), set=MagicMock(), delete=MagicMock())

        with patch.object(ai_mod, "cache", mock_cache):
            wifi_ans = service._resolve_deterministic_database_intent("is there free wifi?")
            print_ans = service._resolve_deterministic_database_intent("can i print here?")
            time_ans = service._resolve_deterministic_database_intent("time in time out in the library?")

            self.assertIsNotNone(wifi_ans, "'is there free wifi?' must resolve at Tier 1 without hitting Tier 3 LLM")
            self.assertIn("2 free wi-fi", wifi_ans.lower())

            self.assertIsNotNone(print_ans, "'can i print here?' must resolve at Tier 1 without hitting Tier 3 LLM")
            self.assertIn("print", print_ans.lower())
            self.assertIn("fee", print_ans.lower())

            self.assertIsNotNone(time_ans, "'time in time out in the library?' must resolve at Tier 1 without hitting Tier 3 LLM")
            self.assertIn("manual username and password", time_ans.lower())

            streamed = service.generate_chat_response("is there free wifi?")
            self.assertIn("2 free wi-fi", streamed.lower())

        registry.get_ordered_strategies.assert_not_called()

    def test_email_reply_draft_uses_hedged_or_fast_budget_and_correct_hours(self) -> None:
        from Features.Services.Implementations import ai_service as ai_mod

        strategy = MagicMock()
        strategy.provider_id = "ollama"
        strategy.complete_chat.return_value = (
            "Dear Juan,\n\n"
            "Thank you for contacting JRMSU Katipunan Campus Library. We are open Monday to Friday, 7:00 AM - 7:00 PM.\n\n"
            "Warm regards,\nJRMSU-Katipunan Campus Library Staff"
        )

        registry = MagicMock()
        registry.get_ordered_strategies.return_value = [strategy]
        service = self._make_ai_service(provider_registry=registry)
        mock_cache = MagicMock(get=MagicMock(return_value=None), add=MagicMock(return_value=True), set=MagicMock(), delete=MagicMock())

        with patch.object(ai_mod, "cache", mock_cache):
            draft = service.generate_email_reply_draft({
                "sender_name": "Juan",
                "subject": "Library Hours and Borrowing",
                "message_text": "What time are you open and what do I bring to borrow books?",
            })

        self.assertIn("Dear Juan,", draft)
        strategy.complete_chat.assert_called()
        messages_arg, gen_config_arg, _ = strategy.complete_chat.call_args[0]
        system_prompt = messages_arg[0]["content"]

        self.assertIn("7:00 am", system_prompt.lower())
        self.assertIn("7:00 pm", system_prompt.lower())
        self.assertNotIn("8:00 am to 5:00 pm", system_prompt.lower())
        self.assertNotIn("library card", system_prompt.lower())
        self.assertLessEqual(
            gen_config_arg.max_tokens,
            260,
            f"Email reply draft num_predict must be <= 260 for fast completion (got {gen_config_arg.max_tokens}).",
        )
        self.assertLessEqual(
            gen_config_arg.read_timeout_seconds,
            35.0,
            f"Email reply draft read_timeout_seconds must be <= 35.0s (got {gen_config_arg.read_timeout_seconds}).",
        )


if __name__ == "__main__":
    unittest.main()
