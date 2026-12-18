#include "Rules/LLLamps.h"

const TCHAR* FLLLamps::Name(ELLFate F)
{
	switch (F)
	{
	case ELLFate::Burned: return TEXT("burned");
	case ELLFate::Called: return TEXT("called");
	case ELLFate::Left: return TEXT("left");
	case ELLFate::Fell: return TEXT("fell");
	default: return TEXT("none");
	}
}

void FLLLamps::Log(const FString& Kind, const FString& Detail)
{
	Journal.Add(FString::Printf(TEXT("{\"t\":%.1f,\"kind\":\"%s\",\"detail\":\"%s\",\"lit\":%d,\"oil\":%d}"), Clock, *Kind, *Detail.ReplaceCharWithEscapedChar(), Count(ELLLamp::Lit), Oil));
}

int32 FLLLamps::Count(ELLLamp S) const
{
	int32 N = 0;
	for (const ELLLamp X : State) N += X == S;
	return N;
}

int32 FLLLamps::Next() const
{
	for (int32 i = 0; i < Slots; ++i) if (State[i] == ELLLamp::Hole || State[i] == ELLLamp::Post) return i;
	return Slots;
}

bool FLLLamps::Load()
{
	const int32 N = FMath::Min(CartMax - Cart, Stock);
	if (N <= 0) return false;
	Stock -= N; Cart += N; ++Trips;
	Log(TEXT("load"), FString::FromInt(N));
	return true;
}

bool FLLLamps::Take()
{
	if (bShoulder || Cart <= 0) return false;
	--Cart; bShoulder = true;
	return true;
}

bool FLLLamps::PutBack()
{
	if (!bShoulder || Cart >= CartMax) return false;
	++Cart; bShoulder = false;
	return true;
}

bool FLLLamps::Plant()
{
	const int32 I = Next();
	if (!bShoulder || I >= Slots || State[I] != ELLLamp::Hole) return false;
	bShoulder = false; State[I] = ELLLamp::Post;
	return true;
}

bool FLLLamps::Light()
{
	const int32 I = Next();
	if (I >= Slots || State[I] != ELLLamp::Post) return false;
	State[I] = ELLLamp::Lit;
	Log(TEXT("light"), FString::FromInt(I + 1));
	return true;
}

void FLLLamps::Feed(int32 Jars)
{
	for (int32 i = 0; i < Slots; ++i) State[i] = i / PerSegment < Jars ? ELLLamp::Lit : ELLLamp::Out;
}

void FLLLamps::Dusk()
{
	const int32 Seg = FMath::Clamp(DuskOil - TavernOil, 0, Slots / PerSegment);
	Oil = DuskOil - TavernOil - Seg;
	Feed(Seg);
	Log(TEXT("dusk"));
}

bool FLLLamps::Strip()
{
	if (Fate != ELLFate::None || IsWeak()) return false;
	++Stripped;
	Log(TEXT("strip"), FString::FromInt(Stripped));
	return true;
}

TArray<FString> FLLLamps::CallsLeft() const
{
	TArray<FString> Out;
	for (const FString& F : Known) if (!Answered.Contains(F)) Out.Add(F);
	return Out;
}

bool FLLLamps::Call(const FString& Fact)
{
	if (Fate != ELLFate::None || !IsWeak() || !Known.Contains(Fact) || Answered.Contains(Fact)) return false;
	Answered.Add(Fact);
	Log(TEXT("call"), Fact);
	return true;
}

bool FLLLamps::Burn()
{
	// 손을 내민 사람에게 불을 붙일 수는 없다
	if (Fate != ELLFate::None || !IsWeak() || HasAnswered()) return false;
	Fate = ELLFate::Burned;
	Oil += SoulOil;
	const int32 Dark = Slots / PerSegment - Count(ELLLamp::Lit) / PerSegment;
	Oil -= Dark;
	Feed(Slots / PerSegment);
	Log(TEXT("fate"), Name(Fate));
	return true;
}

bool FLLLamps::Bring()
{
	if (Fate != ELLFate::None || !HasAnswered()) return false;
	Fate = ELLFate::Called;
	Log(TEXT("fate"), Name(Fate));
	return true;
}

bool FLLLamps::Leave(bool bFell)
{
	if (Fate != ELLFate::None) return false;
	Fate = bFell ? ELLFate::Fell : ELLFate::Left;
	Log(TEXT("fate"), Name(Fate));
	return true;
}

void FLLLamps::NextDay()
{
	Oil += DayOil;
	Oil = FMath::Max(0, Oil - TavernOil);
	const int32 Seg = FMath::Min(Oil, Slots / PerSegment);
	Oil -= Seg;
	Feed(Seg);
	Log(TEXT("day3"));
}
