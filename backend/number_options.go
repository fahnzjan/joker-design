package main

import (
	"encoding/json"
	"slices"
)

// Keep the configured form when a token is edited and saved again.
type numberOptions struct {
	Min    int `json:"min"`
	Max    int `json:"max"`
	Step   int `json:"step"`
	values []int
}

type numberRange numberOptions

func (o *numberOptions) UnmarshalJSON(data []byte) error {
	*o = numberOptions{}
	if data[0] == '[' {
		return json.Unmarshal(data, &o.values)
	}
	return json.Unmarshal(data, (*numberRange)(o))
}

func (o numberOptions) MarshalJSON() ([]byte, error) {
	if o.values != nil {
		return json.Marshal(o.values)
	}
	return json.Marshal(numberRange(o))
}

func (o numberOptions) choices(limit int) []int {
	if o.values != nil {
		if len(o.values) == 0 || len(o.values) > limit {
			return nil
		}
		values := slices.Clone(o.values)
		slices.Sort(values)
		if values[0] < 1 || values[len(values)-1] > limit || len(slices.Compact(values)) != len(o.values) {
			return nil
		}
		return values
	}
	if o.Min < 1 || o.Min > o.Max || o.Max > limit || o.Step < 1 || o.Step > limit {
		return nil
	}
	var values []int
	for n := o.Min; n <= o.Max; n += o.Step {
		values = append(values, n)
	}
	return values
}

func (v videoSpec) durationOptions() numberOptions {
	if v.Durations != nil {
		return *v.Durations
	}
	return numberOptions{Min: v.Min, Max: v.Max, Step: 1}
}
