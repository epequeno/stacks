mod common;

use std::fs;
use std::sync::Arc;

use book_reader::db::Db;
use book_reader::text_index::{
    TextIndexer, extract_page_from_pdf, extract_pages_from_pdf, split_text_pages,
};
use common::write_test_pdf;

#[test]
fn extracts_a_single_page_for_reader_focus() {
    let dir = tempfile::tempdir().unwrap();
    let pdf_path = dir.path().join("book.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            "Page one convex optimization material.",
            "Page two backpropagation and gradients for neural networks.",
        ],
    );
    let page_two = extract_page_from_pdf(&pdf_path, 2).unwrap();
    assert!(page_two.contains("backpropagation and gradients"));
    assert!(!page_two.contains("convex optimization"));
    assert!(extract_page_from_pdf(&pdf_path, 0).is_err());
    assert!(extract_page_from_pdf(&dir.path().join("missing.pdf"), 1).is_err());
}

#[test]
fn splits_pages_on_form_feed_and_preserves_page_numbers() {
    let raw = "First page line\r\n\r\n\r\n\u{000c}\n \u{000c}Third page (with parens)\n";
    let pages = split_text_pages(raw);
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[0].page, 1);
    assert_eq!(pages[0].text, "First page line");
    assert_eq!(pages[1].page, 3);
    assert_eq!(pages[1].text, "Third page (with parens)");
    assert!(split_text_pages("\u{000c}\u{000c}").is_empty());
}

#[test]
fn extracts_searchable_pages_from_pdf_and_retrieves_with_fts5() {
    let dir = tempfile::tempdir().unwrap();
    let pdf_path = dir.path().join("books/ml/math.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            "Convex optimization uses gradients and Hessians for local minima.",
            "Backpropagation computes gradients used to train deep neural networks.",
        ],
    );

    let pages = extract_pages_from_pdf(&pdf_path).unwrap();
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[0].page, 1);
    assert!(pages[0].text.contains("Convex optimization"));
    assert!(pages[1].text.contains("Backpropagation computes gradients"));

    let db = Db::open_memory().unwrap();
    let id = db
        .insert_document("hash-text", "ml/math.pdf", 100, 1, 1)
        .unwrap();
    db.update_document_metadata(id, Some(2), Some("Mathematics for ML"), None)
        .unwrap();
    assert_eq!(db.text_index_state(id).unwrap(), None);

    assert!(db.replace_text_index(id, "hash-text", &pages, 100).unwrap());
    let stats = db.text_index_stats().unwrap();
    assert_eq!(stats.total, 1);
    assert_eq!(stats.indexed, 1);
    assert_eq!(stats.failed, 0);
    assert_eq!(stats.pending, 0);

    let matches = db
        .search_text_pages("\"backpropagation\" OR \"optimization\"", 5, 100)
        .unwrap();
    assert_eq!(matches.len(), 2);
    assert!(matches.iter().all(|page| page.doc_id == id));
    assert!(
        matches
            .iter()
            .any(|page| page.text.contains("optimization"))
    );
    assert!(
        matches
            .iter()
            .any(|page| page.text.contains("Backpropagation"))
    );

    assert!(
        db.search_text_pages("\"nonexistentterm\"", 5, 100)
            .unwrap()
            .is_empty()
    );

    // A stale hash must not overwrite the index for a different edition.
    assert!(
        !db.replace_text_index(id, "other-hash", &pages, 200)
            .unwrap()
    );
    assert!(
        db.mark_text_index_failed(id, "hash-text", "boom", 200)
            .unwrap()
    );
    let failed = db.text_index_state(id).unwrap().unwrap();
    assert_eq!(failed.status, "failed");
    assert_eq!(failed.error.as_deref(), Some("boom"));
    let stats = db.text_index_stats().unwrap();
    assert_eq!(stats.indexed, 0);
    assert_eq!(stats.failed, 1);
    assert_eq!(stats.pending, 0);

    // Missing documents are excluded from retrieval and from the target total.
    db.set_document_missing(id, 300).unwrap();
    let stats = db.text_index_stats().unwrap();
    assert_eq!(stats.total, 0);
    assert!(
        db.search_text_pages("\"backpropagation\"", 5, 100)
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn invalid_pdf_is_recorded_as_failed_without_staying_pending() {
    let dir = tempfile::tempdir().unwrap();
    let pdf_path = dir.path().join("broken.pdf");
    fs::write(&pdf_path, b"not a pdf").unwrap();
    let db = Arc::new(Db::open_memory().unwrap());
    let id = db
        .insert_document("hash-broken", "broken.pdf", 8, 1, 1)
        .unwrap();
    let indexer = TextIndexer::start(db.clone(), dir.path().join("cache"), 1);
    indexer.enqueue_if_needed(id, "hash-broken", pdf_path.clone(), false);

    let mut state = None;
    for _ in 0..80 {
        state = db.text_index_state(id).unwrap();
        if state.as_ref().is_some_and(|s| s.status == "failed") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let state = state.expect("text state");
    assert_eq!(state.status, "failed");
    assert!(state.error.as_deref().unwrap_or("").contains("pdftotext"));
    let stats = db.text_index_stats().unwrap();
    assert_eq!(stats.total, 1);
    assert_eq!(stats.indexed, 0);
    assert_eq!(stats.failed, 1);
    assert_eq!(stats.pending, 0);

    // A new process (new manager) retries previously failed documents.
    write_test_pdf(&pdf_path, &["Recovered searchable text about gradients."]);
    let indexer = TextIndexer::start(db.clone(), dir.path().join("cache"), 1);
    indexer.enqueue_if_needed(id, "hash-broken", pdf_path, false);
    let mut recovered = false;
    for _ in 0..80 {
        if db
            .text_index_state(id)
            .unwrap()
            .is_some_and(|state| state.status == "indexed")
        {
            recovered = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        recovered,
        "failed text index was not retried in a new manager"
    );
    let stats = db.text_index_stats().unwrap();
    assert_eq!(stats.indexed, 1);
    assert_eq!(stats.failed, 0);
}

#[test]
fn text_index_writes_are_guarded_by_current_hash_and_missing_state() {
    let db = Db::open_memory().unwrap();
    let id = db
        .insert_document("hash-v1", "book.pdf", 100, 1, 1)
        .unwrap();
    let pages = vec![book_reader::text_index::ExtractedPage {
        page: 1,
        text: "Lagrange multipliers and duality".into(),
    }];

    // Stale hash is ignored and writes nothing to FTS.
    assert!(!db.replace_text_index(id, "hash-stale", &pages, 10).unwrap());
    assert!(db.text_index_state(id).unwrap().is_none());
    assert!(db.search_text_pages("Lagrange", 5, 20).unwrap().is_empty());

    // Missing document rejects writes even with matching hash.
    db.set_document_missing(id, 15).unwrap();
    assert!(!db.replace_text_index(id, "hash-v1", &pages, 20).unwrap());
    assert!(db.text_index_state(id).unwrap().is_none());

    // Once restored, matching hash succeeds and stale failure markers are ignored.
    db.update_document_path(id, "book.pdf", 100, 2, 25).unwrap();
    assert!(db.replace_text_index(id, "hash-v1", &pages, 30).unwrap());
    assert_eq!(db.search_text_pages("Lagrange", 5, 20).unwrap().len(), 1);
    assert!(
        !db.mark_text_index_failed(id, "hash-stale", "err", 35)
            .unwrap()
    );
    assert_eq!(db.text_index_state(id).unwrap().unwrap().status, "indexed");
}
