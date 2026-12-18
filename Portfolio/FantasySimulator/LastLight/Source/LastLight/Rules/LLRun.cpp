#include "Rules/LLRun.h"

static const TCHAR* Order[] = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon"), TEXT("soeun")};

FLLRun::FLLRun(const FLLStory& InStory, int32 InSeed) : Story(InStory), Seed(InSeed), Rng(InSeed)
{
	for (int32 i = 0; i < 8; ++i) Rng.GetUnsignedInt();  // 작은 시드끼리 첫 값이 비슷한 것을 푼다
	Home = {TEXT("boran"), TEXT("baru"), TEXT("nuri"), TEXT("haeon")};
	TargetId = TEXT("soeun");
	Log(TEXT("start"), FString::FromInt(Seed));
}

const TCHAR* FLLRun::Name(ELLResult R)
{
	switch (R)
	{
	case ELLResult::Saved: return TEXT("saved");
	case ELLResult::Drove: return TEXT("drove");
	case ELLResult::Fooled: return TEXT("fooled");
	case ELLResult::Hurt: return TEXT("hurt");
	case ELLResult::Empty: return TEXT("empty");
	default: return TEXT("none");
	}
}

void FLLRun::Log(const FString& Kind, const FString& Detail)
{
	Journal.Add(FString::Printf(TEXT("{\"t\":%.1f,\"night\":%d,\"kind\":\"%s\",\"detail\":\"%s\"}"), Clock, NightNo, *Kind, *Detail));
}

bool FLLRun::Check(const FString& Cond) const
{
	if (Cond.IsEmpty()) return true;
	const bool bNot = Cond.StartsWith(TEXT("!"));
	FString Key, Value;
	(bNot ? Cond.RightChop(1) : Cond).Split(TEXT(":"), &Key, &Value);
	bool bOk = false;
	if (Key.StartsWith(TEXT("r")))
	{
		const int32 N = FCString::Atoi(*Key.RightChop(1)) - 1;
		bOk = Results.IsValidIndex(N) && Value == Name(Results[N]);
	}
	else if (Key == TEXT("t3")) bOk = NightNo == 3 && TargetId == Value;
	return bOk != bNot;
}

TArray<FString> FLLRun::AtTable() const
{
	TArray<FString> Out;
	for (const TCHAR* W : Order) if (Home.Contains(W)) Out.Add(W);
	return Out;
}

TArray<FLLLine> FLLRun::LinesFor(const FString& Who) const
{
	TArray<FLLLine> Out;
	if (IsOver()) return Out;
	if (const TArray<FLLLine>* L = Story.Evenings[NightNo - 1].Who.Find(Who))
		for (const FLLLine& X : *L) if (Check(X.If)) Out.Add(X);
	const FLLLine Recap = RecapLine();
	if (!Recap.Text.IsEmpty() && Recap.Speaker == Who) Out.Insert(Recap, FMath::Min(1, Out.Num()));
	return Out;
}

FLLLine FLLRun::RecapLine() const
{
	FLLLine L;
	const FLLFact* F = Story.Facts.Find(FooledBy);
	if (!F) return L;
	L.Text = F->Recap;
	// 되짚어 줄 사람이 자리에 없으면 보란의 첫 줄만으로 충분하다. 다른 사람의 목소리로 대신하지 않는다.
	if (Home.Contains(F->RecapBy)) L.Speaker = F->RecapBy; else L.Text.Reset();
	return L;
}

void FLLRun::Serve(const FString& Who)
{
	if (NightNo == 1 && FirstServed.IsEmpty()) FirstServed = Who;
	Log(TEXT("serve"), Who);
}

void FLLRun::Hear(const FLLLine& Line)
{
	for (const FString& F : Line.Facts)
	{
		if (!Heard.Contains(F)) HeardOrder.Add(F);
		Heard.FindOrAdd(F).AddUnique(Line.Speaker);
		Log(TEXT("heard"), F);
	}
	for (const FString& F : Line.Leak) { Leaked.Add(F); Log(TEXT("leak"), F); }
}

TArray<FString> FLLRun::Calls() const
{
	TArray<FString> Out;
	for (const FString& F : HeardOrder) if (Story.Facts[F].Who == TargetId) Out.Add(F);
	return Out;
}

void FLLRun::StartNight()
{
	Tonight = ELLResult::None;
	FooledBy.Reset();
	Voices.Reset();
	if (NightNo == 2)
	{
		Voices.SetNum(2);
		Voices[Rng.RandRange(0, 1)].bReal = true;
	}
	else
	{
		Voices.SetNum(1);
		Voices[0].bReal = Rng.FRand() < (NightNo == 1 ? 0.4f : 0.6f);
	}
	FString D = TargetId;
	for (const FLLVoice& V : Voices) D += V.bReal ? TEXT(" real") : TEXT(" fake");
	Log(TEXT("night"), D);
}

FLLReply FLLRun::Ask(int32 Voice, const FString& Fact)
{
	FLLVoice& V = Voices[Voice];
	const FLLFact& F = Story.Facts[Fact];
	++V.AskCount;
	FLLReply R;
	if (const FLLReply* Before = V.Said.Find(Fact))
	{
		// 사람은 두 번째에 다르게 대답한다. 빈것은 방금 낸 소리를 그대로 다시 낸다.
		if (V.bReal) { R.Text = F.Again; R.Sound = F.AgainSound; } else R = *Before;
		R.bRepeat = true;
	}
	else
	{
		const bool bTrue = V.bReal || F.bPublic || Leaked.Contains(Fact);
		R.Text = bTrue ? F.True : F.Fake;
		R.Sound = bTrue ? F.TrueSound : F.FakeSound;
		V.Said.Add(Fact, R);
		// 사람이 크게 대답한 순간 어둠도 들었다.
		if (V.bReal && !F.bPublic) Leaked.Add(Fact);
		if (!V.bReal && !bTrue) FooledBy = Fact;
	}
	Log(TEXT("ask"), FString::Printf(TEXT("%d %s %s"), Voice, *Fact, R.bRepeat ? TEXT("again") : TEXT("first")));
	return R;
}

bool FLLRun::WantsDoubt(int32 Voice) const
{
	const FLLVoice& V = Voices[Voice];
	return NightNo == 3 && !FirstServed.IsEmpty() && !V.bDoubtDone && !V.bDoubtPending && V.AskCount > 0;
}

bool FLLRun::AnswerDoubt(int32 Voice, const FString& Who)
{
	FLLVoice& V = Voices[Voice];
	const bool bOk = !V.bReal || Who == FirstServed;
	V.bDoubtPending = false;
	V.bDoubtDone = bOk;
	Log(TEXT("doubt_answer"), Who + (Who == FirstServed ? TEXT(" right") : TEXT(" wrong")));
	return bOk;
}

ELLResult FLLRun::Hand(int32 Voice)
{
	FLLVoice& V = Voices[Voice];
	Tonight = V.bReal ? ELLResult::Saved : ELLResult::Fooled;
	for (FLLVoice& X : Voices) X.bGone = true;
	Log(TEXT("hand"), FString::Printf(TEXT("%d %s asks=%d"), Voice, Name(Tonight), V.AskCount));
	return Tonight;
}

void FLLRun::Repel(int32 Voice)
{
	FLLVoice& V = Voices[Voice];
	V.bGone = true;
	// 사람을 쫓은 일이 빈것을 쫓은 일보다 무겁게 남는다.
	if (V.bReal) Tonight = ELLResult::Hurt; else if (Tonight != ELLResult::Hurt) Tonight = ELLResult::Drove;
	Log(TEXT("repel"), FString::Printf(TEXT("%d %s asks=%d"), Voice, V.bReal ? TEXT("real") : TEXT("fake"), V.AskCount));
}

ELLResult FLLRun::EndNight(bool bCollapsed)
{
	if (bCollapsed && Tonight != ELLResult::Saved) Tonight = ELLResult::Fooled;
	if (Tonight == ELLResult::None) Tonight = ELLResult::Empty;
	if (Tonight != ELLResult::Fooled) FooledBy.Reset();
	if (Tonight == ELLResult::Saved) Home.Add(TargetId);
	Results.Add(Tonight);
	Log(TEXT("night_end"), Name(Tonight));
	++NightNo;
	if (NightNo == 2) { TargetId = TEXT("haeon"); Home.Remove(TargetId); }
	else if (NightNo == 3)
	{
		TargetId = Home.Contains(TEXT("soeun")) ? TEXT("nuri") : TEXT("soeun");
		Home.Remove(TargetId);
	}
	return Results.Last();
}
