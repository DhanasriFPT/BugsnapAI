// Requirements a person still has to provide. Shown, never guessed.
function MissingRequirements({ items }) {
  if (!items?.length) {
    return (
      <div className="notice notice-success" data-testid="requirements-complete">
        Requirements, acceptance criteria and testing scope are filled in.
      </div>
    );
  }
  return (
    <div className="notice-block notice-block-warn" role="status" data-testid="missing-requirements">
      <p className="notice-block-title">Needs review: {items.length} missing requirement{items.length === 1 ? '' : 's'}</p>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default MissingRequirements;
