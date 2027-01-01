/** Request from a composer command or an unavailable session model. */
export type ModelPickerRequest = {
  id: number;
  view: 'models' | 'thinking';
};
