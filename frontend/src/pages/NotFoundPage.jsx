import { Link } from 'react-router-dom';
import StateMessage from '../components/StateMessage.jsx';

// Same page header and card as every other page.
function NotFoundPage() {
  return (
    <div>
      <header className="page-header">
        <h1>Page not found</h1>
        <p className="page-subtitle">This address does not match any BugSnap AI page.</p>
      </header>
      <section className="panel">
        <StateMessage
          type="info"
          title="Nothing here"
          action={
            <Link to="/" className="btn btn-primary">
              Go to dashboard
            </Link>
          }
        >
          The page you are looking for does not exist, or the link is out of date.
        </StateMessage>
      </section>
    </div>
  );
}

export default NotFoundPage;
