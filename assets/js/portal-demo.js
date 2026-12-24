(() => {
  const roles = new Map([['student', 'Student'], ['trainer', 'Trainer']]);
  const selected = new URLSearchParams(location.search).get('role');
  if(selected==='admin'){location.replace('/assets/portal-demo.html?v=4&role=trainer');return;}
  const role = roles.has(selected) ? selected : 'student';
  const endpoint = '/api/v1/demo/' + role;
  const form = document.querySelector('#demoLogin');
  const message = document.querySelector('#message');
  document.querySelector('#title').textContent = roles.get(role) + ' demo';
  document.querySelector('#back').href = '/' + role + '-access';
  form.elements.email.value = role + '@demo.test';
  form.elements.password.value = 'MadmanDemo!2026';

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button');
    submit.disabled = true;
    message.textContent = '';
    try {
      const response = await fetch(endpoint + '/login', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      if (response.status === 401) throw new Error('Use the demo credentials shown on the role sign-in page.');
      if (!response.ok) throw new Error('The demo could not sign in. Try again.');
      location.assign((await response.json()).workspace);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });

  fetch(endpoint).then(async response => {
    if (response.ok) location.assign((await response.json()).workspace);
  }).catch(() => {});
})();
