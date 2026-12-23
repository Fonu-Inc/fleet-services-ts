import { expect, it } from 'vitest';
import { AppVersionController } from '../../../apps/auth/src/app-version.controller';

it('answers each app with its own versions and store page', () => {
  const app = (name: string) => ({ minVersion: `${name}-min`, latestVersion: `${name}-latest`, storeUrls: { android: `${name}-play`, ios: `${name}-apple` } });
  const controller = new AppVersionController({ mobileApp: app('main'), installerApp: app('installer') } as never);

  expect(controller.get().data).toEqual({ minVersion: 'main-min', latestVersion: 'main-latest', storeUrl: 'main-play' });
  expect(controller.get('ios', 'installer').data).toEqual({ minVersion: 'installer-min', latestVersion: 'installer-latest', storeUrl: 'installer-apple' });
});
