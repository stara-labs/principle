function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

// Member activation and the own-profile read validate the same stored address.
function workEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(value);
}

export { identifier, workEmail };
