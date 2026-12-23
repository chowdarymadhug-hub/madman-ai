(() => {
  const roles = new Map([['student', 'Student'], ['trainer', 'Trainer'], ['admin', 'Admin']]);
  const selected = new URLSearchParams(location.search).get('role');
  const role = roles.has(selected) ? selected : 'student';
  const endpoint = '/api/v1/demo/' + role;
  const form = document.querySelector('#demoLogin');
  const sections = document.querySelector('#sections');
  const message = document.querySelector('#message');
  const signout = document.querySelector('#signout');
  document.querySelector('#title').textContent = roles.get(role) + ' demo';
  document.querySelector('#back').href = '/' + role + '-access';
  form.elements.email.value = role + '@demo.test';
  form.elements.password.value = 'MadmanDemo!2026';

  function render(data) {
    sections.replaceChildren(...data.sections.map(section => {
      const card = document.createElement('article');
      const title = document.createElement('h2');
      const list = document.createElement('ul');
      title.textContent = section.title;
      for (const row of section.rows) {
        const item = document.createElement('li');
        item.textContent = row;
        list.append(item);
      }
      card.append(title, list);
      return card;
    }));
    form.hidden = true;
    signout.hidden = false;
  }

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
      render(await response.json());
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });

  signout.addEventListener('click', async () => {
    signout.disabled = true;
    try {
      const response = await fetch(endpoint + '/logout', {method: 'DELETE'});
      if (!response.ok) throw new Error('Could not sign out. Try again.');
      sections.replaceChildren();
      signout.hidden = true;
      form.hidden = false;
      message.textContent = 'Signed out of the demo.';
    } catch (error) {
      message.textContent = error.message;
    } finally {
      signout.disabled = false;
    }
  });

  fetch(endpoint).then(async response => {
    if (response.ok) render(await response.json());
  }).catch(() => {});
})();
