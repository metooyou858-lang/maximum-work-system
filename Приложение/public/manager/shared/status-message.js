export function showErrorMessage(container, message, {
  className = 'error', retryLabel, onRetry, retryData,
} = {}) {
  const document = container.ownerDocument;
  const alert = document.createElement('p');
  alert.setAttribute('role', 'alert');
  if (className) alert.className = className;
  alert.textContent = message;
  container.replaceChildren(alert);

  if (retryLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = retryLabel;
    if (retryData) button.dataset[retryData] = '';
    if (onRetry) button.addEventListener('click', onRetry);
    container.append(button);
  }
}
