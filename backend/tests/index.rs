use std::fs;
use std::path::Path;

use book_reader::db::Db;
use book_reader::index::{reconcile, scan_books};

fn write_pdf(root: &Path, rel: &str, bytes: &[u8]) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, bytes).unwrap();
}

fn event_kinds(db: &Db, doc_id: i64) -> Vec<String> {
    db.events_for_doc(doc_id, 1000)
        .unwrap()
        .into_iter()
        .rev()
        .map(|e| e.kind)
        .collect()
}

#[test]
fn scan_ignores_non_pdf_dotfiles_and_symlinks() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "a/one.pdf", b"%PDF-1.4 one");
    write_pdf(root, "two.PDF", b"%PDF-1.4 two");
    write_pdf(root, "notes.txt", b"not a pdf");
    write_pdf(root, ".hidden.pdf", b"%PDF-1.4 hidden");
    write_pdf(root, ".secret/hidden.pdf", b"%PDF-1.4 hidden");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("a/one.pdf"), root.join("link.pdf")).unwrap();
        std::os::unix::fs::symlink(root.join("a"), root.join("linkdir")).unwrap();
    }
    let files = scan_books(root, &[]).unwrap();
    let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, vec!["a/one.pdf", "two.PDF"]);
}

#[test]
fn ignored_folders_are_skipped_and_previously_indexed_docs_become_missing() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "keep/a.pdf", b"%PDF-1.4 keep");
    write_pdf(root, "ARRL/antennas/b.pdf", b"%PDF-1.4 antennas");
    write_pdf(root, "ARRL-book.pdf", b"%PDF-1.4 sibling prefix");
    let db = Db::open_memory().unwrap();

    let first = reconcile(&db, root, 1_000, &[]).unwrap();
    assert_eq!(first.added, 3);

    let ignore = vec!["ARRL".to_string()];
    let files = scan_books(root, &ignore).unwrap();
    let scanned: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(scanned, vec!["ARRL-book.pdf", "keep/a.pdf"]);

    let second = reconcile(&db, root, 2_000, &ignore).unwrap();
    assert_eq!(second.deleted, 1);
    assert_eq!(second.hashed, 0, "ignored files must not be hashed");
    let docs = db.documents_snapshot().unwrap();
    let paths: Vec<&str> = docs.iter().map(|d| d.path.as_str()).collect();
    assert_eq!(paths, vec!["ARRL-book.pdf", "keep/a.pdf"]);

    let third = reconcile(&db, root, 3_000, &ignore).unwrap();
    assert_eq!(third.deleted, 0);
    assert!(third.events.is_empty());
}

#[test]
fn reconcile_indexes_new_files_and_touches_unchanged() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "sub/a.pdf", b"%PDF-1.4 alpha");
    write_pdf(root, "b.pdf", b"%PDF-1.4 beta");
    let db = Db::open_memory().unwrap();

    let first = reconcile(&db, root, 1_000, &[]).unwrap();
    assert_eq!(first.added, 2);
    assert_eq!(first.hashed, 2);
    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 2);
    assert!(docs.iter().all(|d| d.missing_ms.is_none()));
    assert_eq!(docs[0].path, "b.pdf");
    assert_eq!(docs[1].path, "sub/a.pdf");
    for d in &docs {
        assert_eq!(event_kinds(&db, d.id), vec!["added"]);
        assert_eq!(d.added_ms, 1_000);
        assert_eq!(d.last_seen_ms, 1_000);
    }

    let second = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(second.hashed, 0, "unchanged files must not be rehashed");
    assert_eq!(second.added, 0);
    assert!(second.events.is_empty());
    for d in db.documents_snapshot().unwrap() {
        assert_eq!(d.last_seen_ms, 2_000);
        assert_eq!(event_kinds(&db, d.id), vec!["added"]);
    }
}

#[test]
fn rename_is_a_move_not_delete_and_add() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "a.pdf", b"%PDF-1.4 same bytes");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let original_id = db.documents_snapshot().unwrap()[0].id;

    fs::create_dir_all(root.join("new")).unwrap();
    fs::rename(root.join("a.pdf"), root.join("new/b.pdf")).unwrap();

    let out = reconcile(&db, root, 2_000, &[]).unwrap();
    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].id, original_id);
    assert_eq!(docs[0].path, "new/b.pdf");
    assert!(docs[0].missing_ms.is_none());
    assert!(docs[0].added_ms == 1_000);
    assert_eq!(event_kinds(&db, original_id), vec!["added", "moved"]);
    let moved = db.events_for_doc(original_id, 10).unwrap();
    let detail = moved[0].detail.clone().unwrap();
    assert_eq!(detail["from"], "a.pdf");
    assert_eq!(detail["to"], "new/b.pdf");
    assert_eq!(out.deleted, 0);
    assert_eq!(out.moved, 1);
}

#[test]
fn modification_replaces_document_and_keeps_old_data_on_old_hash() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "book.pdf", b"%PDF-1.4 v1");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let old = db.documents_snapshot().unwrap().remove(0);
    db.upsert_reading_state(old.id, 12, 0.25, Some(1.5), 1_100)
        .unwrap();
    db.insert_annotation(
        old.id,
        "note",
        1,
        None,
        None,
        Some("keep me"),
        None,
        None,
        None,
        1_200,
    )
    .unwrap();

    fs::write(root.join("book.pdf"), b"%PDF-1.4 v2 new content").unwrap();
    let out = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(out.modified, 1);
    assert_eq!(out.added, 1);

    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 2);
    let old_after = docs.iter().find(|d| d.id == old.id).unwrap();
    let new_doc = docs.iter().find(|d| d.id != old.id).unwrap();
    assert_eq!(old_after.path, "book.pdf");
    assert!(old_after.missing_ms.is_some());
    assert_eq!(new_doc.path, "book.pdf");
    assert!(new_doc.missing_ms.is_none());
    assert_ne!(old_after.hash, new_doc.hash);
    assert_eq!(event_kinds(&db, old.id), vec!["added", "modified"]);
    assert_eq!(event_kinds(&db, new_doc.id), vec!["added"]);
    assert!(db.reading_state(old.id).unwrap().is_some());
    assert!(db.reading_state(new_doc.id).unwrap().is_none());
    assert_eq!(db.annotations_for_doc(old.id).unwrap().len(), 1);
    assert!(db.annotations_for_doc(new_doc.id).unwrap().is_empty());
}

#[test]
fn touched_file_same_hash_updates_mtime_without_event() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "a.pdf", b"%PDF-1.4 stable");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let id = db.documents_snapshot().unwrap()[0].id;
    // Change mtime without changing content.
    let f = fs::OpenOptions::new()
        .write(true)
        .open(root.join("a.pdf"))
        .unwrap();
    f.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5))
        .unwrap();
    let out = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(out.modified, 0);
    assert_eq!(out.added, 0);
    assert_eq!(out.hashed, 1, "changed mtime triggers rehash");
    assert_eq!(event_kinds(&db, id), vec!["added"]);
    let d = db.document(id).unwrap().unwrap();
    assert_eq!(d.last_seen_ms, 2_000);
    assert!(d.mtime_ms > 1_000 + 4_000);
}

#[test]
fn delete_marks_missing_once_and_return_clears_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "gone.pdf", b"%PDF-1.4 disappear");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let id = db.documents_snapshot().unwrap()[0].id;

    fs::remove_file(root.join("gone.pdf")).unwrap();
    let out = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(out.deleted, 1);
    let d = db.document(id).unwrap().unwrap();
    assert_eq!(d.missing_ms, Some(2_000));
    assert_eq!(event_kinds(&db, id), vec!["added", "deleted"]);

    let again = reconcile(&db, root, 3_000, &[]).unwrap();
    assert_eq!(again.deleted, 0);
    assert_eq!(event_kinds(&db, id), vec!["added", "deleted"]);

    write_pdf(root, "gone.pdf", b"%PDF-1.4 disappear");
    reconcile(&db, root, 4_000, &[]).unwrap();
    let d = db.document(id).unwrap().unwrap();
    assert!(d.missing_ms.is_none());
    assert_eq!(event_kinds(&db, id), vec!["added", "deleted"]);
    assert_eq!(db.documents_snapshot().unwrap().len(), 1);
}

#[test]
fn reconcile_emits_no_deleted_for_move_plus_add_in_same_pass() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "old.pdf", b"%PDF-1.4 moving");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let id = db.documents_snapshot().unwrap()[0].id;

    fs::rename(root.join("old.pdf"), root.join("new.pdf")).unwrap();
    write_pdf(root, "other.pdf", b"%PDF-1.4 brand new");
    let out = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(out.moved, 1);
    assert_eq!(out.added, 1);
    assert_eq!(out.deleted, 0);
    assert_eq!(event_kinds(&db, id), vec!["added", "moved"]);
    let titles: Vec<String> = out.events.iter().map(|e| e.kind.clone()).collect();
    assert!(!titles.iter().any(|k| k == "deleted"));
}

#[test]
fn duplicate_bytes_are_indexed_once_and_not_rehashed() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "a.pdf", b"%PDF-1.4 identical bytes");
    write_pdf(root, "dir/b.pdf", b"%PDF-1.4 identical bytes");
    let db = Db::open_memory().unwrap();

    let first = reconcile(&db, root, 1_000, &[]).unwrap();
    assert_eq!(first.added, 1);
    assert_eq!(first.hashed, 2);
    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].path, "a.pdf");

    let second = reconcile(&db, root, 2_000, &[]).unwrap();
    assert_eq!(
        second.hashed, 0,
        "unchanged duplicate paths must not be rehashed"
    );
    assert!(second.events.is_empty());
    assert_eq!(db.documents_snapshot().unwrap().len(), 1);

    // If the canonical path disappears, the duplicate path takes over the identity.
    fs::remove_file(root.join("a.pdf")).unwrap();
    let third = reconcile(&db, root, 3_000, &[]).unwrap();
    assert_eq!(third.moved, 1);
    assert_eq!(third.deleted, 0);
    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].path, "dir/b.pdf");
    assert!(docs[0].missing_ms.is_none());
    assert_eq!(event_kinds(&db, docs[0].id), vec!["added", "moved"]);
}

#[test]
fn move_into_path_of_modified_file_resolves_consistently() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write_pdf(root, "a.pdf", b"%PDF-1.4 A");
    write_pdf(root, "b.pdf", b"%PDF-1.4 B");
    let db = Db::open_memory().unwrap();
    reconcile(&db, root, 1_000, &[]).unwrap();
    let docs = db.documents_snapshot().unwrap();
    let doc_a = docs.iter().find(|d| d.path == "a.pdf").unwrap().id;
    // Swap the two files' contents at their paths (new hash at each path, both hashes known elsewhere).
    fs::write(root.join("a.pdf"), b"%PDF-1.4 B").unwrap();
    fs::write(root.join("b.pdf"), b"%PDF-1.4 A").unwrap();
    reconcile(&db, root, 2_000, &[]).unwrap();
    let docs = db.documents_snapshot().unwrap();
    assert_eq!(docs.len(), 2);
    let paths: Vec<&str> = docs.iter().map(|d| d.path.as_str()).collect();
    assert!(paths.contains(&"a.pdf") && paths.contains(&"b.pdf"));
    // The two existing identities should both survive attached to a path.
    assert!(docs.iter().any(|d| d.id == doc_a));
    assert!(docs.iter().all(|d| d.missing_ms.is_none()));
}
