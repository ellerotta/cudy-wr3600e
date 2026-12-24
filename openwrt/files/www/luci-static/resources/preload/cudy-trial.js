'use strict';
'require baseclass';
'require rpc';
'require ui';

/* LuCI loads everything in preload/ on every page, whatever the theme */

const callStatus = rpc.declare({ object: 'cudy-trial', method: 'status' });
const callKeep = rpc.declare({ object: 'cudy-trial', method: 'keep' });
const callBack = rpc.declare({ object: 'cudy-trial', method: 'back' });

const settings = {
	full: () => _('The settings volume is full. The saved settings are in use, but new ones cannot be saved. Remove packages or files and restart.'),
	readonly: () => _('The settings volume cannot be written. The saved settings are in use, but every change is lost at the next restart.'),
	ram: () => _('The settings volume cannot be used. The router runs with default settings, and every change is lost at the next restart.')
};

return baseclass.extend({
	__init__() {
		this.refresh();
	},

	refresh() {
		return callStatus().then((st) => {
			if (!L.isObject(st))
				return;

			this.show('cudy-trial', st.trial ? this.trial(st) : null);
			this.show('cudy-settings', settings[st.settings] ? [
				E('h4', {}, [ _('Settings are not saved') ]),
				E('p', {}, [ settings[st.settings]() ])
			] : null);

			if (st.trial)
				window.setTimeout(() => this.refresh(), 30000);
		}).catch(() => {});
	},

	show(id, content) {
		const old = document.getElementById(id);
		const view = document.getElementById('view');

		if (old)
			old.remove();

		if (content && view)
			view.parentNode.insertBefore(E('div', { 'id': id, 'class': 'alert-message warning' }, content), view);
	},

	trial(st) {
		return [
			E('h4', {}, [ _('Trial of firmware %s').format(st.version) ]),
			E('p', {}, [ st.seconds > 0
				? _('The router goes back to the previous firmware at the next restart, and by itself in %d min. Keep this one if everything works.').format(Math.ceil(st.seconds / 60))
				: _('The router goes back to the previous firmware at the next restart. Keep this one if everything works.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn cbi-button-negative', 'click': ui.createHandlerFn(this, 'handleBack') }, [ _('Go back') ]), ' ',
				E('button', { 'class': 'btn cbi-button-positive', 'click': ui.createHandlerFn(this, 'handleKeep') }, [ _('Keep') ])
			])
		];
	},

	handleKeep() {
		return callKeep().then((res) => {
			if (!res.ok)
				throw new Error(_('The boot slot could not be changed, this is still a trial.'));

			ui.addNotification(null, E('p', {}, [ _('This firmware stays. The previous one remains in the other slot.') ]), 'info');
			return this.refresh();
		}).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ]), 'danger'));
	},

	handleBack() {
		if (!confirm(_('Restart now and go back to the previous firmware?')))
			return;

		return callBack().then((res) => {
			if (!res.ok)
				throw new Error(_('This is not a trial.'));

			ui.showModal(_('Going back…'), [
				E('p', { 'class': 'spinning' }, [ _('The router restarts with the previous firmware. This takes about two minutes.') ])
			]);
			ui.awaitReconnect(window.location.host);
		}).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ]), 'danger'));
	}
});
