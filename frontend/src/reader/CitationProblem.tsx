import { Link } from "../router";

export function CitationProblem({
  title,
  message,
  docId,
}: {
  title: string;
  message: string;
  docId?: number;
}) {
  return (
    <section className="empty-state citation-problem" role="alert">
      <h1>{title}</h1>
      <p>{message}</p>
      <div className="reader-recovery-actions">
        <Link to="/" className="btn">
          Back to library
        </Link>
        {docId != null && (
          <Link to={`/read/${docId}`} className="btn-quiet">
            Open normally
          </Link>
        )}
      </div>
    </section>
  );
}
